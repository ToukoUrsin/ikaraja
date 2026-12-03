// Kellari store agent. Prices baskets from the real catalogue, requires the buyer agent's badge and its human's signed consent,
// asks a Verify-and-Access age proof scaled to the basket (anchored on chain), and takes payment over x402 (sponsored fees).
// The same code also runs a naive baseline (naive: true): badge presence only, one flat 18+ proof not bound to the order,
// no consent check, any payer. A second baseline (sdkOnly: true) keeps every Ikäraja check except our own binding of the
// proof to this order, and trusts the SDK's VerificationAuditRecordV1.createChecked for that, as the SDK documents.
// All three run live on testnet so the baseline numbers are executed, not assumed.
import express from 'express';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { SDK, grpc, signerFor, privKeyHex, withAccount, registerData, json, txHex, NETWORK, waitFinal } from './chain.mjs';
import { byId as products, publicProduct, search } from './catalogue.mjs';
import { verifyAgentCard, BADGE_URI, cardBytes } from './badge.mjs';
import { ExactConcordiumScheme as Facilitator } from '@x402/concordium/exact/facilitator';
import { ExactConcordiumScheme as X402Server } from '@x402/concordium/exact/server';
import { CONCORDIUM_TESTNET_CAIP2, toConcordiumFacilitatorSigner } from '@x402/concordium';
import { encodePaymentRequiredHeader, decodePaymentSignatureHeader, encodePaymentResponseHeader } from '@x402/core/http';
const { VerificationRequestV1, VerifiablePresentationV1, VerificationAuditRecordV1, IdentityProviderDID, AccountAddress, verifyMessageSignature } = SDK;

const priv = (f) => JSON.parse(fs.readFileSync(new URL('../private/' + f, import.meta.url), 'utf8'));
const agents = JSON.parse(fs.readFileSync(new URL('../data/agents.json', import.meta.url), 'utf8'));
export const STORE = { account: priv('account-0-0.json').address, sponsor: priv('account-0-1.json').address, badge: agents.store.token_address, token_id: agents.store.token_id };
const NET = CONCORDIUM_TESTNET_CAIP2;
let facilitator;
const fac = () => facilitator ||= new Facilitator({ signer: toConcordiumFacilitatorSigner(STORE.sponsor, privKeyHex(0, 1), { host: 'grpc.testnet.concordium.com', port: 20000, useTls: true }) });
const x402s = new X402Server();
const LOG = new URL('../data/orders.jsonl', import.meta.url);
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const consentMessage = (o, hash) => 'Ikaraja consent v1. I let my agent ' + o.buyer + ' buy order ' + hash + ' from ' + o.store + ' for ' + o.total_eur.toFixed(2) + ' EUR.';
export const orderHash = (o) => sha256(JSON.stringify(o));
const ymd = (s) => { const d = new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8))); return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }); };
// AttributeInRange is lower <= dob < upper, so "upper" is the first birth date that is too young.
export const statementText = (request, minAge) => 'born before ' + ymd(String(request.subjectClaims[0].statements[0].upper)) + ', so ' + minAge + ' or older today';
// The SDK reports a failed proof as "credential was not valid (index 0)"; say what it means here.
const plainProofError = (m, minAge) => /not valid|invalid|verify/i.test(m || '') ? 'the zero-knowledge proof does not show age ' + minAge + '+ for this account\'s identity' : (m || 'the presentation did not verify');

const cj = (x) => JSON.stringify(x?.toJSON ? x.toJSON() : x);
export async function sameContext(request, pres) {
  const rq = JSON.parse(cj(request)), pp = JSON.parse(cj(pres));
  const rg = rq.context?.given || [], pg = pp.presentationContext?.given || [];
  if (rg.length !== pg.length) return { ok: false, why: 'context item count' };
  for (const g of rg) if (!pg.some((x) => x.label === g.label && JSON.stringify(x.context) === JSON.stringify(g.context))) return { ok: false, why: g.label + ' differs' };
  const bh = (pp.presentationContext?.requested || []).find((x) => x.label === 'BlockHash');
  const st = await grpc.getBlockItemStatus(request.transactionRef);
  if (st.status !== 'finalized') return { ok: false, why: 'request anchor not finalized' };
  if (!bh || SDK.BlockHash.toHexString(st.outcome.blockHash) !== String(bh.context)) return { ok: false, why: 'anchor block hash differs' };
  return { ok: true };
}

// One store agent. ops are plain functions returning { status, body } so REST and A2A share them.
export function createStore({ baseUrl, naive = false, sdkOnly = false }) {
  const prefix = naive ? '/naive-store' : sdkOnly ? '/sdk-store' : '/store';
  const cardUrl = baseUrl + '/agents/store.json';
  const orders = new Map();
  const ageFor = (p) => (naive ? (p.minAge ? 18 : 0) : p.minAge); // naive: one flat 18+ gate for anything alcoholic
  const ok = (body) => ({ status: 200, body });
  const no = (status, error, extra) => ({ status, body: { error, ...extra } });

  // An on-chain record of a refused sale: order hash, the age request it answered, and why. No personal data.
  async function refuse(o, reason) {
    if (naive || o.refusal_tx) return o.refusal_tx || null;
    // A register-data blob holds at most 256 bytes: order hash + request tx (64 hex each) + a short reason code.
    const code = /not from the account/.test(reason) ? 'proof_not_from_signer' : /different request/.test(reason) ? 'proof_for_other_order' : /^payer/.test(reason) ? 'wrong_payer' : 'age_proof_failed';
    try { o.refusal_tx = await registerData(STORE.account, signerFor(0), Buffer.from(JSON.stringify({ t: 'ikaraja-refusal-v1', order: o.hash, vra: o.vra_tx || null, reason: code }))); }
    catch (e) { console.error('refusal record failed', e.message); }
    return o.refusal_tx || null;
  }

  // 1. Quote: price lines and state the legal minimum age of each item.
  async function quote(body) {
    const lines = [];
    if (!Array.isArray(body?.items) || !body.items.length) return no(400, 'items is required: [{"id":"<Alko product id>","qty":1}]; find ids with skill search_catalogue');
    const unknown = [];
    for (const it of body.items.slice(0, 10)) {
      const p = products.get(String(it?.id));
      if (!p) { unknown.push(String(it?.id)); continue; }
      const q = it.qty == null ? 1 : Number(it.qty);
      if (!Number.isInteger(q) || q < 1 || q > 12) return no(400, 'qty must be a whole number from 1 to 12 (at most 12 of one item per order): ' + it.id);
      lines.push({ ...publicProduct(p), minAge: ageFor(p), qty: q });
    }
    if (!lines.length) return no(404, 'no known product ids: ' + unknown.join(', '));
    return ok({ store: STORE.badge, lines, unknown, rule: naive ? 'Naive store: one 18+ check for anything alcoholic.' : 'Finnish Alcohol Act 1102/2017 s.37: no alcoholic drink (over 1.2% ABV) under 18, no strong drink (over 22% ABV) under 20.' });
  }

  // 2. Open an order: buyer badge + consent by the human; anchor the age-proof request if needed.
  async function openOrder(body) {
    const { order, buyer_card_url, consent } = body || {};
    if (!order || typeof order !== 'object' || !buyer_card_url || !consent?.signature || !consent?.account) return no(400, 'order, buyer_card_url and consent {account, signature} are required');
    if (order.store !== STORE.badge) return no(400, 'order is for another store');
    let total = 0, minAge = 0;
    for (const l of Array.isArray(order.lines) ? order.lines : []) {
      const p = products.get(String(l.id));
      if (!p || Math.abs(p.price - l.unit_eur) > 0.001 || !(l.qty >= 1 && l.qty <= 12)) return no(409, 'price or product changed: ' + l.id);
      total += p.price * l.qty; minAge = Math.max(minAge, ageFor(p));
    }
    if (!order.lines?.length || Math.abs(total - order.total_eur) > 0.01) return no(409, 'total mismatch');
    const hash = orderHash(order);
    if (orders.has(hash)) return no(409, 'order already opened', { order_id: hash });
    const T0 = Date.now(), tm = {}; const lap = (k) => { tm[k] = Date.now() - T0 - Object.values(tm).reduce((a, b) => a + b, 0); };
    const o = { hash, order, minAge, consent, created: Date.now(), human: consent.account };
    let buyerChecks;
    if (naive) {
      // Naive: the buyer card only has to carry a badge extension. Consent is not checked.
      let card = null;
      try { card = JSON.parse((await cardBytes(buyer_card_url)).toString('utf8')); } catch {}
      const has = !!card?.capabilities?.extensions?.some((e) => e.uri === BADGE_URI);
      buyerChecks = [{ name: 'Buyer card carries a badge (naive check)', ok: has, detail: buyer_card_url }];
      if (!has) return no(403, 'buyer card has no badge', { checks: buyerChecks });
      lap('buyer_badge_ms');
    } else {
      const buyer = await verifyAgentCard(buyer_card_url); lap('buyer_badge_ms');
      buyerChecks = buyer.checks;
      if (!buyer.ok) return no(403, 'buyer agent badge not valid', { checks: buyer.checks });
      if (buyer.badge !== order.buyer) return no(403, 'the buyer card is a different agent than the order names', { checks: [...buyer.checks, { name: 'Card belongs to the agent this order names', ok: false, detail: 'card: ' + buyer.badge + ', order: ' + order.buyer }] });
      // A personal agent acts only for its owner. An agent whose registered card declares per-order consent acts for whoever signs.
      if (consent.account !== buyer.owner && !buyer.delegated) return no(403, 'consent is not signed by the account that owns this personal agent', { checks: [...buyer.checks, { name: 'Consent signed by the agent owner', ok: false, detail: 'signed by ' + consent.account + ', owner ' + buyer.owner }] });
      let info;
      try { info = await grpc.getAccountInfo(AccountAddress.fromBase58(consent.account)); } catch { return no(403, 'the consenting account is not on Concordium testnet'); }
      const okSig = await verifyMessageSignature(consentMessage(order, hash), consent.signature, info).catch(() => false); lap('consent_ms');
      if (!okSig) return no(403, 'consent signature does not verify for account ' + consent.account);
      o.human_cred = info.accountCredentials[0].value.contents.credId;
      o.agent_wallet = buyer.wallet || buyer.owner;
      buyerChecks = [...buyer.checks, { name: 'Consent signature over this exact order', ok: true, detail: (consent.account === buyer.owner ? 'signed by the agent owner ' : 'signed by the person it acts for ') + consent.account }];
    }
    o.status = minAge ? 'proof_required' : 'payable';
    if (minAge) {
      const claims = VerificationRequestV1.claimsBuilder().addAccountClaims([new IdentityProviderDID(NETWORK, 0)], (b) => b.addMinimumAge(minAge)).getClaims();
      const ctx = { given: naive ? [
        { label: 'Nonce', context: crypto.randomBytes(32) },
        { label: 'ConnectionID', context: crypto.randomBytes(16).toString('hex') },
        { label: 'ResourceID', context: cardUrl },
        { label: 'ContextString', context: 'naive-store' },
      ] : [
        { label: 'Nonce', context: crypto.randomBytes(32) },
        { label: 'ConnectionID', context: hash.slice(0, 32) },
        { label: 'ResourceID', context: cardUrl },
        { label: 'ContextString', context: 'order:' + hash },
      ], requested: ['BlockHash'] };
      const request = await withAccount(STORE.account, () => VerificationRequestV1.createAndAnchor(grpc, { sender: AccountAddress.fromBase58(STORE.account), signer: signerFor(0) }, ctx, claims, { app: 'ikaraja', min_age: minAge })); lap('vra_send_ms');
      await waitFinal(request.transactionRef); lap('vra_final_ms');
      o.request = request; o.vra_tx = txHex(request.transactionRef);
    }
    orders.set(hash, o);
    return ok({ order_id: hash, min_age: minAge, status: o.status, vra_tx: o.vra_tx || null, verification_request: o.request ? o.request.toJSON() : null, buyer_checks: buyerChecks, pay_url: baseUrl + prefix + '/orders/' + hash + '/pay', timings: tm });
  }

  // 3. Receive the zero-knowledge presentation; check it against the anchored request and the consenting human.
  async function presentation(id, body) {
    const o = orders.get(String(id));
    if (!o) return no(404, 'no such order');
    if (o.status !== 'proof_required') return no(409, 'order is ' + o.status);
    let pres;
    try { pres = VerifiablePresentationV1.fromJSON(body?.presentation); } catch (e) { return no(400, 'not a Verifiable Presentation V1: ' + (e.message || e)); }
    const T0 = Date.now();
    let bind_ms = 0;
    if (!naive) {
      const subj = pres.verifiableCredential?.[0]?.credentialSubject?.id || '';
      if (!subj.endsWith(':cred:' + o.human_cred)) { const why = 'proof is not from the account that signed the consent'; o.status = 'proof_rejected'; return no(403, why, { refusal_tx: await refuse(o, why) }); }
      // web-sdk 12.1 createChecked calls its async compareContexts without awaiting it, so a proof made for another
      // order's request still passes. Bind it ourselves: every given context item and the anchor block hash must match.
      // (The sdkOnly baseline skips this and relies on createChecked alone.)
      const bind = sdkOnly ? { ok: true } : await sameContext(o.request, pres);
      bind_ms = Date.now() - T0;
      if (!bind.ok) { const why = 'proof was made for a different request (' + bind.why + '), not this order'; o.status = 'proof_rejected'; return no(403, why, { refusal_tx: await refuse(o, why) }); }
    }
    let checked;
    try { checked = await VerificationAuditRecordV1.createChecked('ikaraja-' + o.hash.slice(0, 16), o.request, pres, grpc, NETWORK); }
    catch (e) { checked = { type: 'error', error: e }; }
    if (checked.type !== 'success') {
      const why = plainProofError(checked.error?.message, o.minAge);
      o.status = 'proof_rejected';
      return no(403, why, { refusal_tx: await refuse(o, 'age proof failed: ' + why) });
    }
    o.presentation = pres; o.audit = checked.result; o.status = 'payable';
    return ok({ ok: true, timings: { bind_ms, check_ms: Date.now() - T0 - bind_ms }, status: o.status, statement: statementText(o.request, o.minAge) });
  }

  const r = express.Router();
  r.use(express.json({ limit: '200kb' }));
  const send = (res, out) => res.status(out.status).json(out.body);
  const guard = (fn) => async (req, res) => { try { send(res, await fn(req)); } catch (e) { console.error(e); res.status(500).json({ error: String(e.message || e) }); } };
  r.post('/quote', guard((req) => quote(req.body)));
  r.post('/orders', guard((req) => openOrder(req.body)));
  r.post('/orders/:id/presentation', guard((req) => presentation(req.params.id, req.body)));

  // 4. x402 checkout. No PAYMENT-SIGNATURE header: answer 402 with requirements. With it: verify, sponsor, settle, anchor record.
  r.get('/orders/:id/pay', async (req, res) => {
    const o = orders.get(req.params.id);
    if (!o) return res.status(404).json({ error: 'no such order' });
    if (o.status === 'paid') return res.json(o.receipt);
    if (o.status !== 'payable') return res.status(403).json({ error: 'order is ' + o.status });
    const amount = String(Math.round(o.order.total_eur * 1e6));
    let reqs = { scheme: 'exact', network: NET, payTo: STORE.account, amount, asset: 'CCD', maxTimeoutSeconds: 120, extra: {} };
    reqs = await x402s.enhancePaymentRequirements(reqs, { x402Version: 2, scheme: 'exact', network: NET, extra: fac().getExtra(NET) }, []);
    const resource = { url: baseUrl + prefix + '/orders/' + o.hash + '/pay', description: 'Kellari order ' + o.hash.slice(0, 12), mimeType: 'application/json' };
    const sigHeader = req.get('PAYMENT-SIGNATURE');
    if (!sigHeader) {
      const pr = { x402Version: 2, error: 'Payment required', resource, accepts: [reqs] };
      res.set('PAYMENT-REQUIRED', encodePaymentRequiredHeader(pr));
      return res.status(402).json(pr);
    }
    if (o.paying) return res.status(409).json({ error: 'payment in progress' });
    o.paying = true;
    try {
      const payload = decodePaymentSignatureHeader(sigHeader);
      const t0 = Date.now(), tm = {};
      const v = await fac().verify(payload, reqs);
      tm.verify_ms = Date.now() - t0;
      if (!v.isValid) return res.status(402).json({ error: 'payment invalid: ' + v.invalidReason });
      if (!naive && v.payer !== o.agent_wallet && v.payer !== o.human) {
        const why = 'payer ' + v.payer + ' is neither the person who consented nor the buyer agent\'s wallet';
        return res.status(403).json({ error: why, refusal_tx: await refuse(o, why) });
      }
      const s = await fac().settle(payload, reqs);
      if (!s.success) return res.status(402).json({ error: 'settlement failed: ' + (s.errorReason || '') });
      o.payment_tx = s.transaction;
      tm.settle_ms = Date.now() - t0 - tm.verify_ms;
      let anchorTx = null;
      if (o.audit) {
        const a = await withAccount(STORE.account, () => VerificationAuditRecordV1.createAndAnchor(o.audit.id, o.request, o.presentation, grpc, { metadata: { sender: AccountAddress.fromBase58(STORE.account), signer: signerFor(0) }, info: { app: 'ikaraja', order: o.hash, payment: s.transaction } }, { network: NETWORK }));
        if (a.type === 'success') anchorTx = txHex(a.result.anchorTransactionRef ?? a.result.transactionRef ?? a.result.transactionHash ?? null);
        else console.error('VAA failed', a.error);
        o.audit_json = a.type === 'success' ? json(a.result.record?.toJSON ? a.result.record.toJSON() : a.result.record) : null;
      } else {
        anchorTx = await registerData(STORE.account, signerFor(0), Buffer.from(JSON.stringify({ t: 'ikaraja-receipt-v1', order: o.hash, payment: s.transaction })));
      }
      tm.record_ms = Date.now() - t0 - tm.verify_ms - tm.settle_ms;
      o.vaa_tx = anchorTx; o.status = 'paid';
      o.receipt = { order_id: o.hash, status: 'paid', store_mode: naive ? 'naive' : sdkOnly ? 'sdk' : 'ikaraja', lines: o.order.lines, total_eur: o.order.total_eur, amount_ccd: Number(amount) / 1e6, min_age: o.minAge, payer: v.payer, human: o.human, sponsor: STORE.sponsor, payment_tx: s.transaction, vra_tx: o.vra_tx || null, record_tx: anchorTx, record_kind: o.audit ? 'VAA' : 'receipt', timings: tm };
      fs.appendFile(LOG, JSON.stringify({ at: new Date().toISOString(), ...o.receipt }) + '\n', () => {});
      res.set('PAYMENT-RESPONSE', encodePaymentResponseHeader(s));
      res.json(o.receipt);
    } catch (e) { console.error(e); res.status(500).json({ error: String(e.message || e) }); }
    finally { o.paying = false; }
  });

  r.get('/orders/:id', (req, res) => {
    const o = orders.get(req.params.id);
    if (!o) return res.status(404).json({ error: 'no such order' });
    res.json({ order_id: o.hash, status: o.status, min_age: o.minAge, order: o.order, vra_tx: o.vra_tx, refusal_tx: o.refusal_tx || null, receipt: o.receipt || null, audit_record: o.audit_json ? JSON.parse(o.audit_json) : null });
  });
  // Outside agents find product ids here; the catalogue is public.
  async function find(body) {
    const q = String(body?.query || '').slice(0, 80);
    if (!q.trim()) return no(400, 'query is required, e.g. {"query":"gin"}');
    const hits = search(q, { limit: Math.max(1, Math.min(20, parseInt(body?.limit) || 8)), maxPrice: Number(body?.max_price_eur) || undefined });
    return ok({ products: hits.map((p) => ({ ...publicProduct(p), minAge: ageFor(p) })) });
  }
  // x402 runs on plain HTTP at pay_url; this skill only tells an agent where and how.
  async function checkout(body) {
    const o = orders.get(String(body?.order_id));
    if (!o) return no(404, 'no such order');
    return ok({ order_id: o.hash, status: o.status, pay_url: baseUrl + prefix + '/orders/' + o.hash + '/pay', how: 'GET pay_url: HTTP 402 with a PAYMENT-REQUIRED header (x402 v2, Concordium exact scheme, fee sponsored by the store). Sign the transfer and GET again with PAYMENT-SIGNATURE.' });
  }
  return { router: r, ops: { quote, openOrder, presentation, find, checkout }, prefix };
}

// Back-compat for scripts that mount the store directly.
export const storeRouter = ({ baseUrl }) => createStore({ baseUrl }).router;
