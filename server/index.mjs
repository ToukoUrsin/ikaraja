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
app.use('/agents', express.static(new URL('../public/agents', import.meta.url).pathname, { etag: true, maxAge: 0, setHeaders: (res) => res.set('access-control-allow-origin', '*') }));
app.use(express.static(new URL('../public', import.meta.url).pathname, { maxAge: '5m' }));
app.get('/healthz', (req, res) => res.send('ok'));
app.get('/about', (req, res) => res.redirect('https://github.com/ToukoUrsin/ikaraja'));
export default app;
const api = express.Router();
const ready = (async () => {
  const [{ storeRouter, STORE }, { runShopper }, { PERSONAS, byId: personaById }, { stats, SOURCE }] = await Promise.all([import('./store.mjs'), import('./shopper.mjs'), import('./wallet.mjs'), import('./catalogue.mjs')]);
  mount({ storeRouter, STORE, runShopper, PERSONAS, personaById, stats, SOURCE });
})();
app.use(async (req, res, next) => { try { await ready; next(); } catch (e) { res.status(503).json({ error: 'starting up failed: ' + e.message }); } }, api);

function mount({ storeRouter, STORE, runShopper, PERSONAS, personaById, stats, SOURCE }) {
api.use('/store', storeRouter({ baseUrl: BASE_URL }));

const numbers = (() => { try { return JSON.parse(fs.readFileSync(new URL('../numbers.json', import.meta.url), 'utf8')); } catch { return null; } })();
api.get('/api/state', (req, res) => res.json({
  personas: PERSONAS.map((p) => ({ id: p.id, name: p.name, age: p.age, note: p.note, account: p.account, agent: { card: BASE_URL + '/agents/' + p.agent + '.json', badge: agents[p.agent].token_address, token_id: agents[p.agent].token_id } })),
  store: { name: 'Kellari', card: BASE_URL + '/agents/store.json', impostor: BASE_URL + '/agents/impostor-store.json', badge: STORE.badge, token_id: STORE.token_id, account: STORE.account, sponsor: STORE.sponsor },
  catalogue: { ...stats(), source: SOURCE }, numbers,
}));

// Runs: POST starts one, GET /events streams it (SSE), POST /consent answers the human-consent step.
const runs = new Map();
api.post('/api/runs', express.json({ limit: '10kb' }), (req, res) => {
  const { persona, text, store, force, client_key } = req.body || {};
  const p = personaById[persona];
  const t = String(text || '').trim();
  if (!p) return res.status(400).json({ error: 'Pick a persona.' });
  if (!t) return res.status(400).json({ error: 'Tell the agent what to buy.' });
  if (t.length > 300) return res.status(400).json({ error: 'Keep it under 300 characters.' });
  if (client_key) for (const [id, r] of runs) if (r.client_key === client_key) return res.json({ id });
  const id = crypto.randomBytes(8).toString('hex');
  const run = { id, client_key, events: [], subs: new Set(), consent: null, done: false, created: Date.now() };
  runs.set(id, run);
  const emit = (e) => { run.events.push(e); for (const s of run.subs) s.write('data: ' + JSON.stringify(e) + '\n\n'); if (e.kind === 'done' || e.kind === 'stop' || e.kind === 'error') { run.done = true; for (const s of run.subs) s.end(); } };
  const waitConsent = () => new Promise((resolve) => { run.consent = resolve; setTimeout(() => { if (run.consent) { run.consent = null; resolve(false); } }, 10 * 60 * 1000); });
  const storeCardUrl = BASE_URL + (store === 'impostor' ? '/agents/impostor-store.json' : '/agents/store.json');
  runShopper({ persona: p, text: t, storeCardUrl, baseUrl: BASE_URL, emit, waitConsent, force: !!force }).catch((e) => { console.error(e); emit({ kind: 'error', reason: String(e.message || e) }); });
  res.json({ id });
});
api.get('/api/runs/:id/events', (req, res) => {
  const run = runs.get(req.params.id);
  if (!run) return res.status(404).json({ error: 'Run not found (the demo server may have restarted). Start again.' });
  res.set({ 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  res.flushHeaders();
  for (const e of run.events) res.write('data: ' + JSON.stringify(e) + '\n\n');
  if (run.done) return res.end();
  run.subs.add(res);
  const ka = setInterval(() => res.write(': ka\n\n'), 15000);
  req.on('close', () => { clearInterval(ka); run.subs.delete(res); });
});
api.post('/api/runs/:id/consent', express.json(), (req, res) => {
  const run = runs.get(req.params.id);
  if (!run) return res.status(404).json({ error: 'Run not found.' });
  if (!run.consent) return res.status(409).json({ error: 'Nothing is waiting for consent.' });
  const f = run.consent; run.consent = null; f(req.body?.approve === true);
  res.json({ ok: true });
});
setInterval(() => { const now = Date.now(); for (const [id, r] of runs) if (now - r.created > 60 * 60 * 1000) runs.delete(id); }, 60000).unref();
}
