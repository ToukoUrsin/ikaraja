// A2A (JSON-RPC 2.0, message/send) front for the store agent. The store card's "url" points here. Each request carries
// one data part {skill, input}; the reply is an agent message with one data part {skill, ...result, http_status}.
// Skills: search_catalogue, quote_basket, open_order, age_proof_presentation, checkout_x402. Payment itself stays on HTTP 402
// (x402) at the pay_url open_order returns; checkout_x402 only tells an agent where and how.
import express from 'express';
import crypto from 'node:crypto';
// Calls from our own shopping agent carry this per-process token so the public rate limit does not throttle the demo itself.
export const INTERNAL = crypto.randomBytes(16).toString('hex');

export function a2aRouter(store) {
  const r = express.Router();
  r.use(express.json({ limit: '200kb' }));
  const skills = {
    search_catalogue: (i) => store.ops.find(i),
    quote_basket: (i) => store.ops.quote(i),
    open_order: (i) => store.ops.openOrder(i),
    age_proof_presentation: (i) => store.ops.presentation(i?.order_id, i),
    checkout_x402: (i) => store.ops.checkout(i),
  };
  r.post('/', async (req, res) => {
    const { jsonrpc, id = null, method, params } = req.body || {};
    const fail = (code, message) => res.json({ jsonrpc: '2.0', id, error: { code, message } });
    if (jsonrpc !== '2.0') return fail(-32600, 'Invalid Request: jsonrpc must be "2.0"');
    if (method !== 'message/send') return fail(-32601, 'Method not found: this agent answers message/send');
    const msg = params?.message;
    const part = (msg?.parts || []).find((p) => p.kind === 'data');
    let { skill, input } = part?.data || {};
    // A plain text message is read as a catalogue search, so any A2A client can talk to the store without knowing the skills.
    const text = (msg?.parts || []).find((p) => p.kind === 'text')?.text;
    if (!skill && text) { skill = 'search_catalogue'; input = { query: String(text).slice(0, 200), limit: 5 }; }
    if (!skills[skill]) return fail(-32602, 'Invalid params: send one data part {skill, input}; skills: ' + Object.keys(skills).join(', '));
    try {
      const out = await skills[skill](input || {});
      const parts = [{ kind: 'data', data: { skill, ...out.body, http_status: out.status } }];
      if (!part && text) parts.unshift({ kind: 'text', text: (out.body.products || []).length ? 'Found: ' + out.body.products.map((p) => p.name + ' ' + p.price + ' EUR (' + (p.minAge ? p.minAge + '+' : 'no age limit') + ')').join('; ') + '. To buy, call the skills quote_basket, open_order, age_proof_presentation and checkout_x402 with data parts.' : 'Nothing matched. Send a drink name, e.g. "gin" or "siideri".' });
      res.json({ jsonrpc: '2.0', id, result: { kind: 'message', role: 'agent', messageId: crypto.randomUUID(), contextId: msg.contextId || null, parts } });
    } catch (e) { console.error(e); fail(-32603, 'Internal error: ' + (e.message || e)); }
  });
  r.all('/', (req, res) => res.status(405).json({ error: 'POST a JSON-RPC 2.0 message/send request' }));
  // A body that is not JSON gets the JSON-RPC parse error, not the app's plain error.
  r.use((err, req, res, next) => (err.type === 'entity.parse.failed' ? res.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: the body is not valid JSON' } }) : next(err)));
  return r;
}

// Client side, used by the shopping agent.
export async function a2aSend(url, skill, input, contextId) {
  const r = await fetch(url, {
    method: 'POST', signal: AbortSignal.timeout(120000), headers: { 'content-type': 'application/json', 'x-ikaraja-internal': INTERNAL },
    body: JSON.stringify({ jsonrpc: '2.0', id: crypto.randomUUID(), method: 'message/send', params: { message: { kind: 'message', role: 'user', messageId: crypto.randomUUID(), contextId, parts: [{ kind: 'data', data: { skill, input } }] } } }),
  });
  const t = await r.text();
  let j;
  try { j = JSON.parse(t); } catch { throw new Error('the store agent did not answer ' + skill + ' (HTTP ' + r.status + (t ? ', not JSON' : ', empty reply') + ')'); }
  if (j.error) throw new Error('A2A ' + skill + ': ' + j.error.message);
  const d = j.result?.parts?.find((p) => p.kind === 'data')?.data || {};
  const { http_status: status = 200, skill: _s, ...body } = d;
  return { status, ok: status >= 200 && status < 300, body };
}
