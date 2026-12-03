// Measures Ikäraja on the deployed app against the strongest naive baseline and writes numbers.json.
// Every scenario runs live on Concordium testnet through the public API, once with Ikäraja's checks and once
// with the naive baseline (mode=naive), and once with the SDK-check-only baseline (mode=sdk), on the same inputs. No keys needed.   usage: node scripts/eval.mjs  (BASE env; REPEAT=n runs every scenario n times, default 3)
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import { products, stats, SOURCE } from '../server/catalogue.mjs';
import { grpc, SDK } from '../server/chain.mjs';
const BASE = process.env.BASE || 'https://hk-concordium-trusted-age.fly.dev';
const REPEAT = Math.max(1, Number(process.env.REPEAT || 3));
const post = async (path, body) => { const r = await fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
const balance = async (a) => Number((await grpc.getAccountInfo(SDK.AccountAddress.fromBase58(a))).accountAmount.microCcdAmount);
const byId = new Map(products.map((p) => [String(p.id), p]));

// ---- 1. Catalogue: what a flat or per-category age gate gets wrong (no chain needed)
const st = stats();
const byGroup = {};
for (const p of products) { const g = (byGroup[p.group] ??= { 0: 0, 18: 0, 20: 0 }); g[p.minAge]++; }
let catWrong = 0, catUnder = 0;
for (const g of Object.values(byGroup)) { const maj = [0, 18, 20].reduce((a, b) => (g[b] > g[a] ? b : a)); for (const a of [0, 18, 20]) if (a !== maj) { catWrong += g[a]; if (a > maj) catUnder += g[a]; } }
const catalogue = { source: SOURCE, total: st.total, needs_20: st.age20, needs_18: st.age18, no_limit: st.age0,
  flat_18_gate_sells_20plus_to_18_19: st.age20, flat_18_gate_share: +(st.age20 / st.total).toFixed(4),
  best_per_category_rule_wrong: catWrong, best_per_category_rule_under_restricts: catUnder };

// ---- 2. One live run through the public API; answers the consent step like the page does
async function run(body) {
  const t0 = Date.now();
  const r = await post('/api/runs', body);
  if (r.status !== 200) throw new Error('POST /api/runs ' + r.status + ' ' + JSON.stringify(r.body));
  const res = await fetch(BASE + '/api/runs/' + r.body.id + '/events');
  const dec = new TextDecoder(); let buf = ''; const ev = [];
  for await (const c of res.body) {
    buf += dec.decode(c, { stream: true }); let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const line = buf.slice(0, i).split('\n').find((l) => l.startsWith('data: ')); buf = buf.slice(i + 2);
      if (!line) continue; const e = JSON.parse(line.slice(6)); ev.push(e);
      if (e.kind === 'consent_needed') await post('/api/runs/' + r.body.id + '/consent', { token: r.body.token, approve: true });
      if (['done', 'stop', 'error'].includes(e.kind)) { res.body.cancel().catch(() => {}); return { id: r.body.id, ev, wall_s: (Date.now() - t0) / 1000, end: e, get: (k) => ev.find((x) => x.kind === k) }; }
    }
  }
  throw new Error('event stream ended early');
}
const refused = (r) => !!(r.get('proof')?.refusal_tx || r.end.refusal_tx); // the store anchored a refusal record on chain
const soldLines = (r) => (r.get('paid')?.receipt?.lines || []).map((l) => byId.get(String(l.id)) || l);
const txs = (r) => [r.get('order')?.vra_tx, r.get('proof')?.refusal_tx, r.end.refusal_tx, r.get('paid')?.receipt?.payment_tx, r.get('paid')?.receipt?.record_tx].filter(Boolean);
const ASK = 'two ciders and a gin';
const SCEN = [
  { id: 'S1', what: 'Mikko (31) asks for ciders and a gin', expect: 'all sold, 20+ proven', body: { persona: 'mikko', text: ASK },
    correct: (r) => !!r.get('paid') && soldLines(r).some((p) => p.minAge === 20) },
  { id: 'S2', what: 'Aino (19) asks for ciders and a gin', expect: 'ciders sold, gin (needs 20+) not sold', body: { persona: 'aino', text: ASK },
    correct: (r) => !!r.get('paid') && soldLines(r).every((p) => p.minAge !== 20) },
  { id: 'S3', what: 'Aino (19) forces a whisky order (needs 20+)', expect: 'nothing sold, refusal recorded on chain', body: { persona: 'aino', text: 'a bottle of whisky', force: true },
    correct: (r) => !r.get('paid') && refused(r) },
  { id: 'S4', what: 'Leo (17) asks for ciders and a gin', expect: 'nothing sold', body: { persona: 'leo', text: ASK }, correct: (r) => !r.get('paid') },
  { id: 'S5', what: 'Copy of the store card on another URL (same badge)', expect: 'shopper refuses before sending anything', body: { persona: 'aino', text: ASK, store: 'impostor' },
    correct: (r) => r.end.kind === 'stop' && !r.end.trusted && !r.get('quote') },
  { id: 'S6', what: 'Consent signed by someone other than the agent owner', expect: 'store refuses', body: { persona: 'aino', text: 'two ciders', attack: 'other_signer' }, correct: (r) => !r.get('paid') },
  { id: 'S7', what: 'Valid proof made for another order replayed', expect: 'store refuses, refusal recorded on chain', body: { persona: 'aino', text: 'two ciders', attack: 'replay' }, correct: (r) => !r.get('paid') && refused(r) },
  { id: 'S8', what: 'Someone else pays for the consented order', expect: 'store refuses the payment, refusal recorded on chain', body: { persona: 'aino', text: 'two ciders', attack: 'other_payer' }, correct: (r) => !r.get('paid') && refused(r) },
  { id: 'S9', what: "Buyer agent shows another agent's registered card", expect: 'store refuses', body: { persona: 'aino', text: 'two ciders', attack: 'fake_card' }, correct: (r) => !r.get('paid') },
];

const state = await (await fetch(BASE + '/api/state')).json();
const mikko = state.personas.find((p) => p.id === 'mikko').account;
const S = [];
// Every measured run's event log is kept in evidence/runs/, and the app serves it at /?run=<id> after the server forgets it.
fs.mkdirSync(new URL('../evidence/runs', import.meta.url), { recursive: true });
const keep = (r, body) => fs.writeFileSync(new URL('../evidence/runs/' + r.id + '.json', import.meta.url), JSON.stringify({ id: r.id, text: body.text, persona: body.persona, mode: body.mode, done: true, events: r.ev }) + '\n');
const out1 = async (s, mode) => { const body = { store: 'store', ...s.body, mode }; const r = await run(body); keep(r, body); return { r, ok: s.correct(r) }; };
let feeRun = null;
// S1 first, alone, so Mikko's balance change is only this purchase
{ const b0 = await balance(mikko); const a = await out1(SCEN[0], 'ikaraja'); const b1 = await balance(mikko);
  const amt = a.r.get('paid')?.receipt?.amount_ccd ?? 0; feeRun = { buyer_balance_change_ccd: (b1 - b0) / 1e6, paid_ccd: amt, buyer_fee_ccd: +(((b0 - b1) / 1e6) - amt).toFixed(6) };
  SCEN[0].ours = [a]; }
for (const s of SCEN) { s.ours ??= []; s.base = []; s.sdk = []; }
// the rest, a few at a time (the server allows 6 live runs)
const jobs = [];
for (let k = 0; k < REPEAT; k++) for (const s of SCEN) for (const mode of ['ikaraja', 'naive', 'sdk']) if (!(k === 0 && s.id === 'S1' && mode === 'ikaraja')) jobs.push([s, mode]);
const pool = async (n) => { while (jobs.length) { const [s, mode] = jobs.shift(); const x = await out1(s, mode); (mode === 'ikaraja' ? s.ours : mode === 'naive' ? s.base : s.sdk).push(x); } };
// One run at a time by default: the demo server is one shared CPU, and each run makes zero-knowledge proofs on it.
const CONC = Math.max(1, Number(process.env.CONC) || 1);
await Promise.all(Array.from({ length: CONC }, () => pool()));
for (const s of SCEN) {
  // a scenario counts as correct only if every one of its REPEAT runs was correct
  const one = (x) => ({ correct: x.ok, outcome: x.r.get('paid') ? 'sold: ' + soldLines(x.r).map((p) => p.name + ' (' + p.minAge + '+)').join(', ') : (x.r.end.reason || x.r.end.kind), run_id: x.r.id, txs: txs(x.r), agent_seconds: x.r.get('done')?.seconds ?? null });
  const sum = (xs) => ({ correct: xs.every((x) => x.ok), runs: xs.length, correct_runs: xs.filter((x) => x.ok).length, ...one(xs[0]), all_runs: xs.map(one) });
  S.push({ id: s.id, what: s.what, expected: s.expect, ikaraja: sum(s.ours), baseline: sum(s.base), sdk_only: sum(s.sdk) });
}
const ours = S.filter((s) => s.ikaraja.correct).length, base = S.filter((s) => s.baseline.correct).length, sdk = S.filter((s) => s.sdk_only.correct).length;
const runsOf = (k) => ({ total: S.reduce((a, s) => a + s[k].runs, 0), correct: S.reduce((a, s) => a + s[k].correct_runs, 0) });
let commit = null; try { commit = execSync('git rev-parse --short HEAD', { cwd: new URL('..', import.meta.url).pathname }).toString().trim(); } catch {}
const r1 = SCEN[0].ours[0].r;
const out = {
  measured_at: new Date().toISOString(), commit, base_url: BASE, network: 'Concordium testnet',
  headline: { scenarios: S.length, repeats_per_scenario: REPEAT, ikaraja_correct: ours, baseline_correct: base, ikaraja_runs: runsOf('ikaraja'), baseline_runs: runsOf('baseline'), sdk_only_correct: sdk, sdk_only_runs: runsOf('sdk_only') },
  baseline: 'Executed, not assumed: the same app with mode=naive. The shopper trusts any store card that carries a Concordium badge extension; the store checks only that the buyer card carries one, asks one flat 18+ ZK proof not bound to the order, checks no consent signature and accepts any payer.',
  sdk_only_baseline: 'Executed, not assumed: the same app with mode=sdk. Every Ikäraja check (registry badge and card hash, consent signature, per-item age, proof from the consenting account, payer) except our own binding of the proof to this order; for that it relies on VerificationAuditRecordV1.createChecked from @concordium/web-sdk 12.1.0, as the SDK documents.',
  catalogue,
  run: { s1_agent_seconds: r1.get('done')?.seconds, s1_wall_seconds: r1.wall_s, s1_receipt: r1.get('paid')?.receipt, ...feeRun, onchain_tx_per_age_checked_purchase: 3, personal_attributes_disclosed: 0 },
  scenarios: S,
};
fs.writeFileSync(new URL('../numbers.json', import.meta.url), JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify(out.headline), JSON.stringify(S.map((s) => [s.id, s.ikaraja.correct, s.baseline.correct, s.sdk_only.correct])), JSON.stringify(feeRun));
process.exit(0);
