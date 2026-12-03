import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
const PORT = Number(process.env.PORT || 8080);
// A flaky testnet node must not take the demo down: log and keep serving.
process.on('unhandledRejection', (e) => console.error('unhandledRejection', e?.message || e));
process.on('uncaughtException', (e) => console.error('uncaughtException', e?.message || e));
const BASE_URL = process.env.BASE_URL || 'https://hk-concordium-trusted-age.fly.dev';
const agents = JSON.parse(fs.readFileSync(new URL('../data/agents.json', import.meta.url), 'utf8'));
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use('/agents', express.static(new URL('../public/agents', import.meta.url).pathname, { etag: true, maxAge: 0, setHeaders: (res) => res.set('access-control-allow-origin', '*') }));
app.use(express.static(new URL('../public', import.meta.url).pathname, { maxAge: '5m' }));
app.get('/favicon.ico', (req, res) => res.redirect(301, '/favicon.svg'));
app.get('/healthz', (req, res) => res.send('ok'));
// The store agent's A2A card at the well-known path, for clients that discover agents by domain.
app.get(['/.well-known/agent-card.json', '/.well-known/agent.json'], (req, res) => { res.set('access-control-allow-origin', '*'); res.sendFile(new URL('../public/agents/store.json', import.meta.url).pathname); });
app.get('/about', (req, res) => res.redirect('https://github.com/ToukoUrsin/ikaraja'));
export default app;
const api = express.Router();
const ready = (async () => {
  const [{ createStore, STORE }, { a2aRouter, INTERNAL }, { runShopper, ATTACKS, plan, matchPlan }, { PERSONAS, byId: personaById, OPERATOR }, { stats, SOURCE }, { grpc, SDK }] = await Promise.all([import('./store.mjs'), import('./a2a.mjs'), import('./shopper.mjs'), import('./wallet.mjs'), import('./catalogue.mjs'), import('./chain.mjs')]);
  mount({ INTERNAL, createStore, STORE, a2aRouter, runShopper, ATTACKS, plan, matchPlan, PERSONAS, personaById, OPERATOR, stats, SOURCE, grpc, SDK });
})();
app.use(async (req, res, next) => { try { await ready; next(); } catch (e) { res.status(503).json({ error: 'starting up failed: ' + e.message }); } }, api);
// Malformed JSON and other errors answer in JSON, not an HTML stack page.
app.use((req, res) => { if (req.accepts(['html', 'json']) === 'html') return res.status(404).type('html').send('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Not found · Ikäraja</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:560px;margin:15vh auto;padding:0 20px;color:#15171A;background:#F4F2EE"><h1 style="font-size:22px">Nothing here</h1><p><a href="/" style="color:inherit">Back to Ikäraja</a></p>'); res.status(404).json({ error: 'Not found.' }); });
app.use((err, req, res, next) => { if (res.headersSent) return next(err); res.status(err.status || 500).json({ error: err.type === 'entity.parse.failed' ? 'The request body is not valid JSON.' : String(err.message || err) }); });

// Simple per-IP limiter: every order opened costs the store a testnet transaction, so nobody gets to spam them.
let INTERNAL = null;
function limiter(max, windowMs) {
  const hits = new Map();
  setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (now - v[0] > windowMs) hits.delete(k); }, 60000).unref();
  return (req, res, next) => {
    if (INTERNAL && req.get('x-ikaraja-internal') === INTERNAL) return next();
    const ip = req.get('fly-client-ip') || req.ip || 'x'; const now = Date.now();
    const v = (hits.get(ip) || []).filter((t) => now - t < windowMs);
    if (v.length >= max) { const wait = Math.ceil((windowMs - (now - v[0])) / 1000); res.set('retry-after', String(wait)); return res.status(429).json({ error: 'Too many runs from your address. Try again in ' + Math.max(1, Math.round(wait / 60)) + ' min.' }); }
    v.push(now); hits.set(ip, v); next();
  };
}

function mount({ INTERNAL: internal, createStore, STORE, a2aRouter, runShopper, ATTACKS, plan, matchPlan, PERSONAS, personaById, OPERATOR, stats, SOURCE, grpc, SDK }) {
INTERNAL = internal;
const store = createStore({ baseUrl: BASE_URL });
const naive = createStore({ baseUrl: BASE_URL, naive: true });
const sdkOnly = createStore({ baseUrl: BASE_URL, sdkOnly: true });
const orderLimit = limiter(40, 60 * 60 * 1000);
api.post(['/store/orders', '/naive-store/orders', '/sdk-store/orders', '/a2a/store', '/a2a/naive-store', '/a2a/sdk-store'], orderLimit);
api.use('/store', store.router);
api.use('/naive-store', naive.router);
api.use('/sdk-store', sdkOnly.router);
api.use('/a2a/store', a2aRouter(store));
api.use('/a2a/naive-store', a2aRouter(naive));
api.use('/a2a/sdk-store', a2aRouter(sdkOnly));

const numbers = (() => { try { return JSON.parse(fs.readFileSync(new URL('../numbers.json', import.meta.url), 'utf8')); } catch { return null; } })();
const card = (slug) => ({ card: BASE_URL + '/agents/' + slug + '.json', badge: agents[slug].token_address, token_id: agents[slug].token_id });
api.get('/api/state', (req, res) => res.json({
  personas: PERSONAS.map((p) => ({ id: p.id, name: p.name, age: p.age, note: p.note, account: p.account, agent: card(p.agent) })),
  open_agent: { ...card(OPERATOR.agent), account: OPERATOR.account },
  store: { name: 'Kellari', card: BASE_URL + '/agents/store.json', impostor: BASE_URL + '/agents/impostor-store.json', a2a: BASE_URL + '/a2a/store', badge: STORE.badge, token_id: STORE.token_id, account: STORE.account, sponsor: STORE.sponsor },
  attacks: ATTACKS, catalogue: { ...stats(), source: SOURCE }, numbers,
}));

// The planner alone (no chain, no money): what the agent would put in the basket for a request. scripts/plan-eval.mjs uses it.
const planLimit = limiter(300, 60 * 60 * 1000);
api.get('/api/plan', planLimit, async (req, res) => {
  const t = String(req.query.text || '').trim();
  if (!t) return res.status(400).json({ error: 'text is required' });
  if (t.length > 300) return res.status(400).json({ error: 'Keep it under 300 characters.' });
  const pl = await plan(t);
  const m = matchPlan(pl);
  const { byId } = await import('./catalogue.mjs');
  res.json({ text: t, source: pl.source, note: pl.note || null, plan: pl.items, unmatched: m.unmatched, capped: m.capped, budget: m.budget, lines: m.lines.map((l) => { const p = byId.get(l.id); return { label: l.label, qty: l.qty, id: p.id, name: p.name, group: p.group, abv: p.abv, price: p.price, volume: p.volume, country: p.country, minAge: p.minAge }; }) });
});

// Runs: POST starts one (returns id + token), GET /events streams it (SSE), POST /consent and /presentation answer the human
// steps; both need the run's token, so only the page that started a run can answer for it.
const runs = new Map();
const HUMAN_WAIT_MS = 3 * 60 * 1000;
let live = 0;
const runLimit = limiter(200, 60 * 60 * 1000); // the full eval is 81 runs
api.post('/api/runs', express.json({ limit: '10kb' }), runLimit, async (req, res) => {
  const { persona, account, text, store: which = 'store', mode = 'ikaraja', attack = null, force, client_key } = req.body || {};
  const t = String(text || '').trim();
  const wallet = persona === 'wallet';
  const p = wallet ? null : personaById[persona];
  if (!wallet && !p) return res.status(400).json({ error: 'Pick who is shopping.' });
  if (!t) return res.status(400).json({ error: 'Tell the agent what to buy.' });
  if (t.length > 300) return res.status(400).json({ error: 'Keep it under 300 characters.' });
  if (!['store', 'impostor'].includes(which)) return res.status(400).json({ error: 'Unknown store agent.' });
  if (!['ikaraja', 'naive', 'sdk'].includes(mode)) return res.status(400).json({ error: 'Unknown store mode.' });
  if (attack && !ATTACKS[attack]) return res.status(400).json({ error: 'Unknown attack.' });
  if (wallet && attack) return res.status(400).json({ error: 'Attacks run with the demo personas, not your own wallet.' });
  if (wallet) {
    try { await grpc.getAccountInfo(SDK.AccountAddress.fromBase58(String(account || ''))); }
    catch { return res.status(400).json({ error: 'That account is not on Concordium testnet. Switch your wallet to testnet and pick an account with an identity.' }); }
  }
  if (client_key) for (const [id, r] of runs) if (r.client_key === client_key) return res.json({ id, token: r.token });
  if (live >= 6) return res.status(503).json({ error: 'The demo is busy with other runs. Try again in a minute.' });
  const id = crypto.randomBytes(8).toString('hex'), token = crypto.randomBytes(16).toString('hex');
  const run = { id, token, client_key, text: t, persona: wallet ? 'wallet' : p.id, events: [], subs: new Set(), waiting: null, done: false, created: Date.now() };
  runs.set(id, run);
  live++;
  const end = () => { if (!run.done) { run.done = true; live--; for (const s of run.subs) s.end(); } };
  const emit = (e) => { run.events.push(e); for (const s of run.subs) s.write('data: ' + JSON.stringify(e) + '\n\n'); if (e.kind === 'done' || e.kind === 'stop' || e.kind === 'error') end(); };
  const waitHuman = (kind) => new Promise((resolve) => {
    const timer = setTimeout(() => { if (run.waiting?.kind === kind) { run.waiting = null; resolve({ timeout: true }); } }, HUMAN_WAIT_MS);
    run.waiting = { kind, resolve: (v) => { clearTimeout(timer); run.waiting = null; resolve(v); } };
  });
  const storeCardUrl = BASE_URL + (which === 'impostor' ? '/agents/impostor-store.json' : '/agents/store.json');
  runShopper({ text: t, persona: p, account: wallet ? String(account) : null, mode, attack, storeCardUrl, baseUrl: BASE_URL, emit, waitHuman, force: !!force })
    .catch((e) => { console.error(e); emit({ kind: 'error', reason: String(e.message || e) }); });
  res.json({ id, token });
});
// Runs live in memory; the measured runs behind numbers.json are also kept in evidence/runs/ so their links keep working.
const saved = (id) => { if (!/^[0-9a-f]{16}$/.test(id)) return null; try { return JSON.parse(fs.readFileSync(new URL('../evidence/runs/' + id + '.json', import.meta.url), 'utf8')); } catch { return null; } };
api.get('/api/runs/:id', (req, res) => {
  const run = runs.get(req.params.id) || saved(req.params.id);
  if (!run) return res.status(404).json({ error: 'Run not found.' });
  res.json({ id: run.id, text: run.text, persona: run.persona || null, done: run.done ?? true, waiting: run.waiting?.kind || null, saved: !runs.has(req.params.id) });
});
api.get('/api/runs/:id/events', (req, res) => {
  const run = runs.get(req.params.id) || saved(req.params.id);
  if (!run) return res.status(404).json({ error: 'Run not found (the demo server may have restarted). Start again.' });
  if (!runs.has(req.params.id)) { res.set({ 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }); for (const e of run.events) res.write('data: ' + JSON.stringify(e) + '\n\n'); return res.end(); }
  res.set({ 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  res.flushHeaders();
  for (const e of run.events) res.write('data: ' + JSON.stringify(e) + '\n\n');
  if (run.done) return res.end();
  run.subs.add(res);
  const ka = setInterval(() => res.write(': ka\n\n'), 15000);
  req.on('close', () => { clearInterval(ka); run.subs.delete(res); });
});
const answer = (kind, pick) => [express.json({ limit: '200kb' }), (req, res) => {
  const run = runs.get(req.params.id);
  if (!run) return res.status(404).json({ error: 'Run not found.' });
  if (req.body?.token !== run.token) return res.status(403).json({ error: 'Only the page that started this run can answer it.' });
  if (run.waiting?.kind !== kind) return res.status(409).json({ error: 'Nothing is waiting for that answer.' });
  run.waiting.resolve(pick(req.body));
  res.json({ ok: true });
}];
api.post('/api/runs/:id/consent', ...answer('consent', (b) => ({ approve: b.approve === true, signature: b.signature })));
api.post('/api/runs/:id/presentation', ...answer('proof', (b) => (b.presentation ? { presentation: b.presentation } : { error: String(b.error || 'declined').slice(0, 200) })));
setInterval(() => { const now = Date.now(); for (const [id, r] of runs) if (now - r.created > 60 * 60 * 1000) runs.delete(id); }, 60000).unref();
}
