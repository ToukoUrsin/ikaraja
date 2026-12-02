// Kellari store agent. Prices baskets from the real catalogue, requires the buyer agent's badge and its human's signed consent,
// asks a Verify-and-Access age proof scaled to the basket (anchored on chain), and takes payment over x402 (sponsored fees).
import express from 'express';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { SDK, grpc, signerFor, privKeyHex, withAccount, registerData, json, txHex, NETWORK, waitFinal } from './chain.mjs';
import { byId as products, publicProduct } from './catalogue.mjs';
import { verifyAgentCard } from './badge.mjs';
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
const orders = new Map();
const LOG = new URL('../data/orders.jsonl', import.meta.url);
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const consentMessage = (o, hash) => 'Ikaraja consent v1. I let my agent ' + o.buyer + ' buy order ' + hash + ' from ' + o.store + ' for ' + o.total_eur.toFixed(2) + ' EUR.';
export const orderHash = (o) => sha256(JSON.stringify(o));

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

export function storeRouter({ baseUrl }) {
  const r = express.Router();
  r.use(express.json({ limit: '200kb' }));
  const cardUrl = baseUrl + '/agents/store.json';

  // 1. Quote: price lines and state the legal minimum age of each item.
  r.post('/quote', (req, res) => {
    const lines = [];
    for (const it of (req.body?.items || []).slice(0, 10)) {
      const p = products.get(String(it.id));
      if (!p) continue;
      lines.push({ ...publicProduct(p), qty: Math.max(1, Math.min(12, parseInt(it.qty) || 1)) });
    }
    res.json({ store: STORE.badge, lines, rule: 'Finnish Alcohol Act 1102/2017 s.37: no alcoholic drink (over 1.2% ABV) under 18, no strong drink (over 22% ABV) under 20.' });
  });

  // 2. Open an order: buyer badge + consent signature by the buyer agent's owner; anchor the age-proof request if needed.
  r.post('/orders', async (req, res) => {
    try {
      const { order, buyer_card_url, consent } = req.body || {};
      if (!order || !buyer_card_url || !consent?.signature) return res.status(400).json({ error: 'order, buyer_card_url and consent are required' });
      if (order.store !== STORE.badge) return res.status(400).json({ error: 'order is for another store' });
      let total = 0, minAge = 0;
      for (const l of order.lines || []) {
        const p = products.get(String(l.id));
        if (!p || Math.abs(p.price - l.unit_eur) > 0.001) return res.status(409).json({ error: 'price or product changed: ' + l.id });
        total += p.price * l.qty; minAge = Math.max(minAge, p.minAge);
      }
      if (!order.lines?.length || Math.abs(total - order.total_eur) > 0.01) return res.status(409).json({ error: 'total mismatch' });
      const hash = orderHash(order);
      if (orders.has(hash)) return res.status(409).json({ error: 'order already opened', order_id: hash });
      const T0 = Date.now(), tm = {}; const lap = (k) => { tm[k] = Date.now() - T0 - Object.values(tm).reduce((a, b) => a + b, 0); };
      const buyer = await verifyAgentCard(buyer_card_url); lap('buyer_badge_ms');
      if (!buyer.ok || buyer.badge !== order.buyer) return res.status(403).json({ error: 'buyer agent badge not valid', checks: buyer.checks });
      const info = await grpc.getAccountInfo(AccountAddress.fromBase58(buyer.owner));
      const okSig = await verifyMessageSignature(consentMessage(order, hash), consent.signature, info); lap('consent_ms');
      if (!okSig) return res.status(403).json({ error: 'consent signature does not verify against the agent owner account' });
      const o = { hash, order, minAge, buyer_owner: buyer.owner, buyer_cred: info.accountCredentials[0].value.contents.credId, consent, created: Date.now(), status: minAge ? 'proof_required' : 'payable' };
      if (minAge) {
        const claims = VerificationRequestV1.claimsBuilder().addAccountClaims([new IdentityProviderDID(NETWORK, 0)], (b) => b.addMinimumAge(minAge)).getClaims();
        const ctx = { given: [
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
      res.json({ order_id: hash, min_age: minAge, status: o.status, vra_tx: o.vra_tx || null, verification_request: o.request ? o.request.toJSON() : null, buyer_checks: buyer.checks, timings: tm });
    } catch (e) { console.error(e); res.status(500).json({ error: String(e.message || e) }); }
  });

  // 3. Receive the zero-knowledge presentation; check it against the anchored request and the buyer agent's owner.
  r.post('/orders/:id/presentation', async (req, res) => {
    const o = orders.get(req.params.id);
    if (!o) return res.status(404).json({ error: 'no such order' });
    if (o.status !== 'proof_required') return res.status(409).json({ error: 'order is ' + o.status });
    try {
      const pres = VerifiablePresentationV1.fromJSON(req.body.presentation);
      const subj = pres.verifiableCredential?.[0]?.credentialSubject?.id || '';
      if (!subj.endsWith(':cred:' + o.buyer_cred)) return res.status(403).json({ error: 'proof is not from the account that owns the buyer agent' });
      // web-sdk 12.1 createChecked calls its async compareContexts without awaiting it, so a proof made for another
      // order's request still passes. Bind it ourselves: every given context item and the anchor block hash must match.
      const T0 = Date.now();
      const bind = await sameContext(o.request, pres);
      const bind_ms = Date.now() - T0;
      if (!bind.ok) { return res.status(403).json({ error: 'proof was made for a different request (' + bind.why + '), not this order.' }); }
      const checked = await VerificationAuditRecordV1.createChecked('ikaraja-' + o.hash.slice(0, 16), o.request, pres, grpc, NETWORK);
      if (checked.type !== 'success') { o.status = 'proof_rejected'; return res.status(403).json({ error: 'the presentation does not prove age ' + o.minAge + '+ for the account that owns the shopper agent (' + (checked.error?.message || 'invalid') + ').' }); }
      o.presentation = pres; o.audit = checked.result; o.status = 'payable';
      res.json({ ok: true, timings: { bind_ms, check_ms: Date.now() - T0 - bind_ms }, status: o.status, statement: 'dob ≤ ' + o.request.subjectClaims[0].statements[0].upper + ' (age ≥ ' + o.minAge + ')' });
    } catch (e) { console.error(e); res.status(400).json({ error: String(e.message || e) }); }
  });

  // 4. x402 checkout. No PAYMENT-SIGNATURE header: answer 402 with requirements. With it: verify, sponsor, settle, anchor record.
  r.get('/orders/:id/pay', async (req, res) => {
    const o = orders.get(req.params.id);
    if (!o) return res.status(404).json({ error: 'no such order' });
    if (o.status === 'paid') return res.json(o.receipt);
    if (o.status !== 'payable') return res.status(403).json({ error: 'order is ' + o.status });
    const amount = String(Math.round(o.order.total_eur * 1e6));
    let reqs = { scheme: 'exact', network: NET, payTo: STORE.account, amount, asset: 'CCD', maxTimeoutSeconds: 120, extra: {} };
    reqs = await x402s.enhancePaymentRequirements(reqs, { x402Version: 2, scheme: 'exact', network: NET, extra: fac().getExtra(NET) }, []);
    const resource = { url: baseUrl + '/store/orders/' + o.hash + '/pay', description: 'Kellari order ' + o.hash.slice(0, 12), mimeType: 'application/json' };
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
      if (v.payer !== o.buyer_owner) return res.status(403).json({ error: 'payer is not the account that consented' });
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
      o.receipt = { order_id: o.hash, status: 'paid', total_eur: o.order.total_eur, amount_ccd: Number(amount) / 1e6, min_age: o.minAge, payer: v.payer, sponsor: STORE.sponsor, payment_tx: s.transaction, vra_tx: o.vra_tx || null, record_tx: anchorTx, record_kind: o.audit ? 'VAA' : 'receipt', timings: tm };
      fs.appendFile(LOG, JSON.stringify({ at: new Date().toISOString(), ...o.receipt }) + '\n', () => {});
      res.set('PAYMENT-RESPONSE', encodePaymentResponseHeader(s));
      res.json(o.receipt);
    } catch (e) { console.error(e); res.status(500).json({ error: String(e.message || e) }); }
    finally { o.paying = false; }
  });

  r.get('/orders/:id', (req, res) => {
    const o = orders.get(req.params.id);
    if (!o) return res.status(404).json({ error: 'no such order' });
    res.json({ order_id: o.hash, status: o.status, min_age: o.minAge, order: o.order, vra_tx: o.vra_tx, receipt: o.receipt || null, audit_record: o.audit_json ? JSON.parse(o.audit_json) : null });
  });
  return r;
}
