// Cold-start shim: answers with node:http alone so the page shows while express, the chain SDK and the catalogue load.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const PUB = new URL('../public', import.meta.url).pathname;
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
let app = null;
const waiting = [];
const server = http.createServer((req, res) => {
  if (app) return app(req, res);
  const u = new URL(req.url, 'http://x');
  let p = path.normalize(decodeURIComponent(u.pathname)).replace(/^(\.\.[/\\])+/, '');
  if (p === '/') p = '/index.html';
  const f = path.join(PUB, p);
  if (f.startsWith(PUB) && fs.existsSync(f) && fs.statSync(f).isFile()) {
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', ...(p.startsWith('/agents/') ? { 'access-control-allow-origin': '*' } : {}) });
    idle();
    return fs.createReadStream(f).pipe(res);
  }
  if (u.pathname === '/healthz') { res.writeHead(200); return res.end('ok'); }
  waiting.push([req, res]); // API calls wait for the app
  load();
});
// Loading the app blocks the event loop for seconds on a cold machine, so it starts only once the page has had time to load
// (or at once when an API call arrives).
let started = false, timer = null;
const load = () => { if (started) return; started = true; clearTimeout(timer); console.log('loading app at', process.uptime().toFixed(2) + 's'); import('./index.mjs').then((m) => { app = m.default; for (const [q, s] of waiting.splice(0)) app(q, s); console.log('app ready at', process.uptime().toFixed(2) + 's'); }).catch((e) => { console.error('app failed', e); for (const [, s] of waiting.splice(0)) { s.writeHead(503); s.end('starting failed'); } }); };
const idle = () => { if (started) return; clearTimeout(timer); timer = setTimeout(load, 1500); };
server.listen(Number(process.env.PORT || 8080), '0.0.0.0', () => { console.log('listening at', process.uptime().toFixed(2) + 's'); idle(); });
