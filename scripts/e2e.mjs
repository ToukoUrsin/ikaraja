// Drives one run against a deployed instance through the public API, approving consent automatically.
// usage: node scripts/e2e.mjs <persona> "<text>" [impostor] [force] [naive] [attack=other_signer|replay|other_payer|fake_card]   (BASE env)
const BASE = process.env.BASE || 'https://hk-concordium-trusted-age.fly.dev';
const [persona, text, ...flags] = process.argv.slice(2);
const r = await fetch(BASE + '/api/runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ persona, text, store: flags.includes('impostor') ? 'impostor' : 'store', force: flags.includes('force'), mode: flags.includes('naive') ? 'naive' : 'ikaraja', attack: (flags.find((f) => f.startsWith('attack=')) || '').slice(7) || null }) });
const { id, token, error } = await r.json();
if (!id) { console.log(JSON.stringify({ error })); process.exit(1); }
const res = await fetch(BASE + '/api/runs/' + id + '/events');
const dec = new TextDecoder(); let buf = ''; const events = [];
for await (const chunk of res.body) {
  buf += dec.decode(chunk, { stream: true });
  let i;
  while ((i = buf.indexOf('\n\n')) >= 0) {
    const block = buf.slice(0, i); buf = buf.slice(i + 2);
    const line = block.split('\n').find((l) => l.startsWith('data: '));
    if (!line) continue;
    const ev = JSON.parse(line.slice(6)); events.push(ev);
    if (ev.kind === 'consent_needed') await fetch(BASE + '/api/runs/' + id + '/consent', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, approve: true }) });
    if (['done', 'stop', 'error'].includes(ev.kind)) { console.log(JSON.stringify({ id, events })); process.exit(0); }
  }
}
console.log(JSON.stringify({ id, events, ended: 'stream closed' }));
