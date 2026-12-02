// The shopping agent. Acts for one persona: plans the basket (LLM), checks the store agent's badge before anything else,
// drops items its human cannot legally buy (checked inside the wallet, nothing disclosed), asks the human to consent to the
// exact order, proves age with a ZK proof bound to the order, pays over x402, and keeps the receipt.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { plan } from './llm.mjs';
import { search, byId as products, publicProduct } from './catalogue.mjs';
import { verifyAgentCard } from './badge.mjs';
import { canProve, prove, signConsent, payX402, lockAccount } from './wallet.mjs';
import { consentMessage, orderHash } from './store.mjs';
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from '@x402/core/http';
const agents = JSON.parse(fs.readFileSync(new URL('../data/agents.json', import.meta.url), 'utf8'));

export async function runShopper({ persona, text, storeCardUrl, baseUrl, emit, waitConsent, force = false }) {
  const me = agents[persona.agent];
  const myCard = baseUrl + '/agents/' + persona.agent + '.json';
  const t0 = Date.now();
  const step = (kind, data) => emit({ kind, ms: Date.now() - t0, ...data });

  // Plan
  const pl = await plan(text);
  const lines = [];
  for (const it of pl.items) {
    const hits = search(it.query, { group: it.group, maxPrice: it.max_price_eur || undefined, limit: 1 });
    const hit = hits[0] || search(it.query || it.label, { limit: 1 })[0];
    if (hit) lines.push({ label: it.label, id: hit.id, qty: it.qty });
  }
  step('plan', { source: pl.source, note: pl.note, items: pl.items.map((i) => i.label), picked: lines.map((l) => ({ ...publicProduct(products.get(l.id)), qty: l.qty, label: l.label })) });
  if (!lines.length) return step('stop', { reason: 'Nothing in the catalogue matched. Try "two ciders and a gin".' });

  // Check the store agent before talking business
  const store = await verifyAgentCard(storeCardUrl);
  step('verify_store', { ok: store.ok, checks: store.checks, badge: store.badge, owner: store.owner, card: storeCardUrl });
  if (!store.ok) return step('stop', { reason: 'Refused: this store agent failed the Concordium badge check, so the agent will not send it your data or money.' });
  const storeApi = new URL(storeCardUrl).origin + '/store';

  // Quote
  const q = await (await fetch(storeApi + '/quote', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: lines }) })).json();
  // Wallet-side legality check: which items can this person prove they are old enough for? Nothing leaves the wallet.
  const keep = [], dropped = [];
  for (const l of q.lines) (force || l.minAge === 0 || canProve(persona, l.minAge) ? keep : dropped).push(l);
  step('quote', { rule: q.rule, lines: q.lines, forced: force, dropped: dropped.map((d) => ({ name: d.name, minAge: d.minAge })) });
  if (!keep.length) return step('stop', { reason: persona.name + ' cannot prove the age these items need, so the agent buys nothing. The store never learned who asked.' });

  // Consent from the human, for the exact order
  const order = { store: store.badge, buyer: me.token_address, lines: keep.map((l) => ({ id: l.id, qty: l.qty, unit_eur: l.price })), total_eur: Math.round(keep.reduce((s, l) => s + l.price * l.qty, 0) * 100) / 100, created_at: new Date().toISOString(), nonce: crypto.randomBytes(8).toString('hex') };
  const hash = orderHash(order);
  const message = consentMessage(order, hash);
  const minAge = Math.max(0, ...keep.map((l) => l.minAge));
  step('consent_needed', { order, hash, message, minAge, lines: keep });
  const approved = await waitConsent();
  if (!approved) return step('stop', { reason: persona.name + ' declined. Nothing was signed or paid.' });
  const signature = await signConsent(persona, message);
  step('consent', { signer: persona.account, hash });

  // Open the order; the store checks our badge and consent, and anchors its age-proof request (VRA) on chain
  const or = await fetch(storeApi + '/orders', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ order, buyer_card_url: myCard, consent: { account: persona.account, signature } }) });
  const oj = await or.json();
  if (!or.ok) return step('stop', { reason: 'Store refused the order: ' + oj.error });
  step('order', { order_id: oj.order_id, min_age: oj.min_age, vra_tx: oj.vra_tx, buyer_checks: oj.buyer_checks, timings: oj.timings });

  // Prove age in zero knowledge, bound to this order
  if (oj.verification_request) {
    const tp = Date.now();
    const pres = await prove(persona, oj.verification_request);
    const prove_ms = Date.now() - tp;
    const pr = await fetch(storeApi + '/orders/' + oj.order_id + '/presentation', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ presentation: pres }) });
    const pj = await pr.json();
    step('proof', { ok: pr.ok, statement: pj.statement, error: pj.error, bytes: JSON.stringify(pres).length, timings: { prove_ms, ...(pj.timings || {}) } });
    if (!pr.ok) return step('stop', { reason: 'Store rejected the proof: ' + pj.error });
  }

  // Pay over x402
  const payUrl = storeApi + '/orders/' + oj.order_id + '/pay';
  const r402 = await fetch(payUrl);
  if (r402.status !== 402) return step('stop', { reason: 'Expected HTTP 402 from the store, got ' + r402.status });
  const pr = decodePaymentRequiredHeader(r402.headers.get('PAYMENT-REQUIRED'));
  const reqs = pr.accepts[0];
  const payToOk = reqs.payTo === store.wallet;
  step('payment_required', { amount_ccd: Number(reqs.amount) / 1e6, asset: reqs.asset, payTo: reqs.payTo, sponsor: reqs.extra?.feePayer, payToMatchesBadge: payToOk });
  if (!payToOk) return step('stop', { reason: 'Refused: the 402 asks to pay an account that is not the store agent wallet in its badge.' });
  const receipt = await lockAccount(persona, async () => {
    const pp = await payX402(persona, reqs, pr.x402Version);
    const payload = { ...pp, accepted: reqs, resource: pr.resource };
    const r = await fetch(payUrl, { headers: { 'PAYMENT-SIGNATURE': encodePaymentSignatureHeader(payload) } });
    return { ok: r.ok, body: await r.json() };
  });
  if (!receipt.ok) return step('stop', { reason: 'Payment failed: ' + receipt.body.error });
  step('paid', { receipt: receipt.body });
  return step('done', { seconds: Math.round((Date.now() - t0) / 100) / 10 });
}
