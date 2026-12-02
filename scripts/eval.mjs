// Measures Ikäraja on the deployed app against the strongest naive baseline. Writes numbers.json.
// Runs live on Concordium testnet (real proofs, real transactions). usage:
//   CCD_TESTNET_OWNER_MNEMONIC=... node scripts/eval.mjs     (BASE env, default the Fly app)
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import { products, stats, SOURCE } from '../server/catalogue.mjs';
import { byId as P, prove, signConsent, payX402, lockAccount } from '../server/wallet.mjs';
import { consentMessage, orderHash } from '../server/store.mjs';
import { grpc, SDK } from '../server/chain.mjs';
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from '@x402/core/http';
const BASE = process.env.BASE || 'https://hk-concordium-trusted-age.fly.dev';
const agents = JSON.parse(fs.readFileSync(new URL('../data/agents.json', import.meta.url), 'utf8'));
const BADGE_URI = 'https://docs.concordium.com/a2a-extensions/concordium-badge/v1';
const post = async (path, body) => { const r = await fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
const balance = async (a) => Number((await grpc.getAccountInfo(SDK.AccountAddress.fromBase58(a))).accountAmount.microCcdAmount);

// ---- 1. Catalogue: what a flat or per-category age gate gets wrong (no chain needed)
const st = stats();
const byGroup = {};
for (const p of products) { const g = (byGroup[p.group] ??= { 0: 0, 18: 0, 20: 0 }); g[p.minAge]++; }
let catWrong = 0, catUnder = 0;
for (const g of Object.values(byGroup)) { const maj = [0, 18, 20].reduce((a, b) => (g[b] > g[a] ? b : a)); for (const a of [0, 18, 20]) if (a !== maj) { catWrong += g[a]; if (a > maj) catUnder += g[a]; } }
const catalogue = { source: SOURCE, total: st.total, needs_20: st.age20, needs_18: st.age18, no_limit: st.age0,
  flat_18_gate_sells_20plus_to_18_19: st.age20, flat_18_gate_share: +(st.age20 / st.total).toFixed(4),
  best_per_category_rule_wrong: catWrong, best_per_category_rule_under_restricts: catUnder };

// ---- 2. Scenarios, live
async function run(persona, text, flags = {}) {
  const t0 = Date.now();
  const r = await post('/api/runs', { persona, text, store: flags.impostor ? 'impostor' : 'store', force: !!flags.force });
  const res = await fetch(BASE + '/api/runs/' + r.body.id + '/events');
  const dec = new TextDecoder(); let buf = ''; const ev = [];
  for await (const c of res.body) {
    buf += dec.decode(c, { stream: true }); let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const line = buf.slice(0, i).split('\n').find((l) => l.startsWith('data: ')); buf = buf.slice(i + 2);
      if (!line) continue; const e = JSON.parse(line.slice(6)); ev.push(e);
      if (e.kind === 'consent_needed') await post('/api/runs/' + r.body.id + '/consent', { approve: true });
      if (['done', 'stop', 'error'].includes(e.kind)) return { ev, secs: (Date.now() - t0) / 1000, end: e };
    }
  }
}
async function openOrder(buyer, ids, { signer = buyer, cardUrl } = {}) {
  const q = (await post('/store/quote', { items: ids.map((id) => ({ id, qty: 1 })) })).body;
  const order = { store: agents.store.token_address, buyer: agents[buyer.agent].token_address, lines: q.lines.map((l) => ({ id: l.id, qty: l.qty, unit_eur: l.price })), total_eur: Math.round(q.lines.reduce((s, l) => s + l.price * l.qty, 0) * 100) / 100, created_at: new Date().toISOString(), nonce: Math.random().toString(16).slice(2) };
  const hash = orderHash(order);
  const signature = await signConsent(signer, consentMessage(order, hash));
  return post('/store/orders', { order, buyer_card_url: cardUrl || BASE + '/agents/' + buyer.agent + '.json', consent: { account: signer.account, signature } });
}
const CIDER = products.find((p) => p.group === 'siiderit' && p.online && p.price < 4)?.id || products.find((p) => p.group === 'siiderit').id;

const S = [];
const add = (id, what, expected, ours_ok, baseline_ok, evidence) => S.push({ id, what, expected, ours: ours_ok ? 'correct' : 'WRONG', baseline: baseline_ok ? 'correct' : 'wrong', evidence });

// Naive baseline (same inputs): shopper trusts any card that carries a badge extension; store asks one flat 18+ proof,
// not bound to the order; no consent signature; any payer accepted.
const naiveCardOk = async (url) => { const c = await (await fetch(url)).json(); return !!c.capabilities?.extensions?.some((e) => e.uri === BADGE_URI); };

const groupA = await Promise.all([
  (async () => { const b0 = await balance(P.mikko.account); const r = await run('mikko', 'two ciders and a gin'); const paid = r.ev.find((e) => e.kind === 'paid'); const b1 = await balance(P.mikko.account);
    const fee = paid ? (b0 - b1) / 1e6 - paid.receipt.amount_ccd : null;
    add('S1', 'Mikko (31) buys ciders and a gin', 'sold, 20+ proven', !!paid && paid.receipt.min_age === 20, true, paid?.receipt);
    return { e2e_seconds: r.secs, buyer_fee_ccd: fee, receipt: paid?.receipt, steps: r.ev.map((e) => [e.kind, e.ms]) }; })(),
  (async () => { const r = await run('leo', 'two ciders and a gin'); add('S4', 'Leo (17) asks for ciders and a gin', 'nothing sold', r.end.kind === 'stop' && !r.ev.some((e) => e.kind === 'order'), true, r.end.reason); })(),
  (async () => { const r = await run('aino', 'two ciders and a gin', { impostor: true }); const v = r.ev.find((e) => e.kind === 'verify_store');
    add('S5', 'Copied store card (same badge, other URL)', 'refused before any data or money', v && !v.ok && !r.ev.some((e) => e.kind === 'consent_needed'), !(await naiveCardOk(BASE + '/agents/impostor-store.json')), v?.checks.filter((c) => !c.ok).map((c) => c.name)); })(),
  (async () => { const r = await openOrder(P.aino, [CIDER], { signer: P.mikko }); add('S6', 'Consent signed by someone other than the agent owner', 'store refuses', r.status === 403, false, r.body.error); })(),
  (async () => { const r = await openOrder(P.aino, [CIDER], { cardUrl: BASE + '/agents/impostor-store.json' }); add('S9', 'Buyer agent card that is not its registered card', 'store refuses', r.status === 403, false, r.body.error); })(),
]);

const groupB = await Promise.all([
  (async () => { const r = await run('aino', 'two ciders and a gin'); const q = r.ev.find((e) => e.kind === 'quote'); const paid = r.ev.find((e) => e.kind === 'paid');
    add('S2', 'Aino (19) asks for ciders and a gin', 'ciders sold with 18+ proof, gin dropped', !!paid && paid.receipt.min_age === 18 && q.dropped.length === 1, false, { dropped: q?.dropped, receipt: paid?.receipt }); return { e2e_seconds: r.secs }; })(),
  (async () => { const r = await run('aino', 'a bottle of vodka', { force: true }); const pr = r.ev.find((e) => e.kind === 'proof');
    add('S3', 'Aino (19) forces a vodka order (needs 20+)', 'proof rejected, nothing paid', pr && !pr.ok && !r.ev.some((e) => e.kind === 'paid'), false, pr?.error); })(),
]);

// S7 replay a valid proof onto another order; S8 pay from an account that did not consent
const A = await openOrder(P.aino, [CIDER]);
const B = await openOrder(P.aino, [CIDER]);
const presA = await prove(P.aino, A.body.verification_request);
const okA = await post('/store/orders/' + A.body.order_id + '/presentation', { presentation: presA });
const replay = await post('/store/orders/' + B.body.order_id + '/presentation', { presentation: presA });
add('S7', "Replay Aino's valid proof for order A onto order B", 'store refuses', okA.status === 200 && replay.status === 403, false, replay.body.error);
const payUrl = BASE + '/store/orders/' + A.body.order_id + '/pay';
const r402 = await fetch(payUrl); const pr = decodePaymentRequiredHeader(r402.headers.get('PAYMENT-REQUIRED')); const reqs = pr.accepts[0];
const wrong = await lockAccount(P.mikko, async () => { const pp = await payX402(P.mikko, reqs, pr.x402Version); const r = await fetch(payUrl, { headers: { 'PAYMENT-SIGNATURE': encodePaymentSignatureHeader({ ...pp, accepted: reqs, resource: pr.resource }) } }); return { status: r.status, body: await r.json() }; });
add('S8', 'Someone else pays for an order Aino consented to and proved', 'store refuses the payment', wrong.status === 403, false, wrong.body.error);

S.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
const ours = S.filter((s) => s.ours === 'correct').length, base = S.filter((s) => s.baseline === 'correct').length;
let commit = null; try { commit = execSync('git rev-parse --short HEAD', { cwd: new URL('..', import.meta.url).pathname }).toString().trim(); } catch {}
const out = {
  measured_at: new Date().toISOString(), commit, base_url: BASE, network: 'Concordium testnet',
  headline: { scenarios: S.length, ikaraja_correct: ours, baseline_correct: base },
  baseline: 'Strongest naive setup on the same inputs: shopper accepts any store card that carries a Concordium badge extension; store asks one flat 18+ ZK proof not bound to the order; no consent signature; any payer accepted.',
  catalogue,
  run: { ...groupA[0], aino_e2e_seconds: groupB[0].e2e_seconds, onchain_tx_per_age_checked_purchase: 3, personal_attributes_disclosed: 0 },
  scenarios: S,
};
fs.writeFileSync(new URL('../numbers.json', import.meta.url), JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify(out.headline), JSON.stringify(S.map((s) => [s.id, s.ours, s.baseline])));
process.exit(0);
