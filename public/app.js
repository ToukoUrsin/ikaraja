const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const EXP = 'https://ccdexplorer.io/testnet';
const txLink = (h, label) => h ? '<a href="' + EXP + '/transaction/' + esc(h) + '" target="_blank" rel="noopener">' + esc(label || h.slice(0, 10) + '…' + h.slice(-6)) + '</a>' : '';
const acctLink = (a) => a ? '<a href="' + EXP + '/account/' + esc(a) + '" target="_blank" rel="noopener">' + esc(a.slice(0, 6) + '…' + a.slice(-4)) + '</a>' : '';
const eur = (n) => '€' + Number(n).toFixed(2);
const ageTag = (a) => '<span class="age a' + a + '">' + (a ? a + '+' : 'any age') + '</span>';
const fmtMs = (ms) => (ms / 1000).toFixed(1) + ' s';
const CHIPS = ['Two ciders and a gin for Saturday', 'A bottle of whisky for my dad', 'Six lagers and a red wine under 15 euros', 'Alcohol-free bubbly for a party'];

let state = null, persona = null, es = null, busy = false, followLog = false;
// New steps scroll into view while a run goes, until the reader scrolls on their own.
for (const t of ['wheel', 'touchmove', 'keydown']) addEventListener(t, () => { followLog = false; }, { passive: true });

async function init() {
  try { state = await (await fetch('/api/state')).json(); } catch { $('#formErr').hidden = false; $('#formErr').textContent = 'The demo server did not answer. Reload in a moment.'; return; }
  const box = $('#personas');
  box.innerHTML = state.personas.map((p) => '<button type="button" class="persona" role="radio" aria-checked="false" data-id="' + esc(p.id) + '"><b>' + esc(p.name) + '</b><span>' + esc(p.note) + '</span><span class="yrs">age ' + esc(p.age) + '</span></button>').join('');
  box.addEventListener('click', (e) => { const b = e.target.closest('.persona'); if (b) pick(b.dataset.id); });
  pick(sessionStorage.getItem('persona') || 'aino');
  $('#chips').innerHTML = CHIPS.map((c) => '<button type="button" class="chip">' + esc(c) + '</button>').join('');
  $('#chips').addEventListener('click', (e) => { const c = e.target.closest('.chip'); if (c) { $('#ask').value = c.textContent; $('#ask').focus(); } });
  const c = state.catalogue;
  if (c && c.total) $('#fact').innerHTML = '<strong>' + c.age20.toLocaleString('en') + '</strong> of <strong>' + c.total.toLocaleString('en') + '</strong> real Alko products are over 22% ABV, so Finnish law sets the age limit at 20, not 18. A flat "18+" gate sells all of them to 18- and 19-year-olds.';
  $('#links').innerHTML = 'On chain: store agent ' + acctLink(state.store.account) + ' (badge ' + esc(state.store.badge) + '), fee sponsor ' + acctLink(state.store.sponsor) + ', <a href="' + esc(state.store.card) + '" target="_blank" rel="noopener">store agent card</a>.';
  $('#runForm').addEventListener('submit', submit);
  const rid = new URLSearchParams(location.search).get('run');
  if (rid) follow(rid);
}

function pick(id) {
  persona = state.personas.find((p) => p.id === id) || state.personas[0];
  sessionStorage.setItem('persona', persona.id);
  for (const b of document.querySelectorAll('.persona')) b.setAttribute('aria-checked', String(b.dataset.id === persona.id));
}

function setBusy(b) { busy = b; const g = $('#go'); g.disabled = b; g.textContent = b ? 'Agent at work…' : 'Send the agent'; }

async function submit(e) {
  e.preventDefault();
  if (busy) return;
  const err = $('#formErr'); err.hidden = true;
  const text = $('#ask').value.trim();
  if (!text) { err.hidden = false; err.textContent = 'Tell the agent what to buy, or tap an example.'; $('#ask').focus(); return; }
  setBusy(true);
  try {
    const body = { persona: persona.id, text, store: new FormData($('#runForm')).get('store'), force: $('#force').checked, client_key: crypto.randomUUID?.() || String(Math.random()) };
    const r = await fetch('/api/runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || 'The server refused the run.');
    history.pushState(null, '', '?run=' + j.id);
    follow(j.id);
  } catch (x) { err.hidden = false; err.textContent = x.message; setBusy(false); }
}

addEventListener('popstate', () => { const rid = new URLSearchParams(location.search).get('run'); if (rid) follow(rid); else { es?.close(); $('#log').hidden = true; setBusy(false); } });

function follow(id) {
  es?.close();
  $('#steps').innerHTML = '';
  $('#log').hidden = false;
  $('#logTitle').textContent = 'The agent at work';
  setBusy(true);
  pending('Planning the basket');
  es = new EventSource('/api/runs/' + id + '/events');
  let ended = false;
  es.onmessage = (m) => { const ev = JSON.parse(m.data); render(ev, id); if (['done', 'stop', 'error'].includes(ev.kind)) { ended = true; es.close(); setBusy(false); } };
  es.onerror = () => {
    if (ended) return;
    es.close(); setBusy(false); clearPending();
    fetch('/api/runs/' + id + '/events').then((r) => { if (r.status === 404) add('bad', 'This run is gone', '<p>The demo server restarted or the run is over an hour old. Start a new one above.</p>'); else add('bad', 'Connection lost', '<p>Reload the page to pick the run up again.</p>'); });
  };
  $('#log').scrollIntoView({ behavior: smooth(), block: 'start' });
  followLog = true;
}
const smooth = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

function clearPending() { $('#steps .step.wait')?.remove(); }
function pending(title) { clearPending(); add('wait', title, ''); }
function add(cls, title, html, ms) {
  const li = document.createElement('li');
  li.className = 'step ' + cls;
  li.innerHTML = '<span class="dot" aria-hidden="true"></span><h3><span>' + esc(title) + '</span>' + (ms != null ? '<time>' + fmtMs(ms) + '</time>' : '') + '</h3>' + html;
  $('#steps').appendChild(li);
  if (followLog) requestAnimationFrame(() => li.scrollIntoView({ behavior: smooth(), block: 'nearest' }));
  return li;
}
const checks = (cs) => '<ul class="checks">' + cs.map((c) => '<li class="' + (c.ok ? 'ok' : 'no') + '"><i>' + (c.ok ? '✓' : '✕') + '</i><span>' + esc(c.name) + (c.detail ? '<small>' + esc(c.detail) + '</small>' : '') + '</span></li>').join('') + '</ul>';

function render(ev, runId) {
  clearPending();
  const k = ev.kind;
  if (k === 'plan') {
    add('', 'Planned the basket', '<p>' + (ev.source === 'keywords' ? 'Matched by keywords (language model not used)' : ev.source === 'cache' ? 'Planned by the language model (cached plan)' : 'Planned by the language model') + ' against the Alko catalogue.' + (ev.note ? ' ' + esc(ev.note) : '') + '</p>' +
      '<table class="lines">' + ev.picked.map((p) => '<tr><td>' + p.qty + ' × <a href="' + esc(p.url) + '" target="_blank" rel="noopener">' + esc(p.name) + '</a>' + ageTag(p.minAge) + '<span class="meta">' + esc(p.group) + ' · ' + p.abv + '% · ' + p.volume + ' l</span></td><td>' + eur(p.price * p.qty) + '</td></tr>').join('') + '</table>', ev.ms);
    pending('Checking the store agent\'s badge');
  } else if (k === 'verify_store') {
    add(ev.ok ? '' : 'bad', ev.ok ? 'Store agent is the real Kellari' : 'Store agent failed the badge check', checks(ev.checks), ev.ms);
    if (ev.ok) pending('Asking for a quote');
  } else if (k === 'quote') {
    const dropped = ev.dropped || [];
    add('', 'Got a quote', '<p>' + esc(ev.rule) + '</p>' + (dropped.length ? '<p>The wallet checked locally and ' + esc(persona?.name || 'the buyer') + ' cannot prove the age for ' + dropped.length + ' item' + (dropped.length > 1 ? 's' : '') + ', so the agent drops ' + (dropped.length > 1 ? 'them' : 'it') + ' before asking. The store never sees what was dropped.</p>' : '') + (ev.forced ? '<p>Wallet check skipped: the whole basket goes to the store.</p>' : '') +
      '<table class="lines">' + ev.lines.map((l) => '<tr class="' + (dropped.some((d) => d.name === l.name) ? 'out' : '') + '"><td>' + l.qty + ' × ' + esc(l.name) + ageTag(l.minAge) + '</td><td>' + eur(l.price * l.qty) + '</td></tr>').join('') + '</table>', ev.ms);
  } else if (k === 'consent_needed') {
    const li = add('wait', 'Your consent', '<div class="consent"><p>The agent wants to buy ' + ev.lines.map((l) => l.qty + ' × ' + esc(l.name)).join(', ') + ' for <b>' + eur(ev.order.total_eur) + '</b>' + (ev.minAge ? ', proving you are ' + ev.minAge + '+' : '') + '. Approving signs this with your account key:</p><code>' + esc(ev.message) + '</code><div class="btns"><button class="yes" type="button">Approve and sign</button><button class="no" type="button">Decline</button></div></div>', ev.ms);
    li.querySelectorAll('.consent button').forEach((b) => b.addEventListener('click', async () => {
      li.querySelectorAll('.consent button').forEach((x) => (x.disabled = true));
      const approve = b.classList.contains('yes');
      const r = await fetch('/api/runs/' + runId + '/consent', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ approve }) });
      li.querySelector('.btns').outerHTML = '<p>' + (r.ok ? (approve ? 'Approved.' : 'Declined.') : 'Already answered.') + '</p>';
      li.classList.remove('wait');
      if (approve && r.ok) pending('Signing and opening the order');
    }));
  } else if (k === 'consent') {
    add('', 'Signed the consent', '<p class="tx">Order hash ' + esc(ev.hash.slice(0, 16)) + '… signed by ' + acctLink(ev.signer) + '</p>', ev.ms);
    pending('Store checks the shopper agent and anchors its age request (waits for testnet finality)');
  } else if (k === 'order') {
    add('', ev.min_age ? 'Store asked for proof of ' + ev.min_age + '+' : 'Store opened the order', checks(ev.buyer_checks || []) + (ev.vra_tx ? '<p class="tx">Verification request anchored: ' + txLink(ev.vra_tx) + '</p>' : '<p>No age-restricted items, so no proof needed.</p>'), ev.ms);
    pending(ev.min_age ? 'Proving age in zero knowledge' : 'Paying');
  } else if (k === 'proof') {
    add(ev.ok ? '' : 'bad', ev.ok ? 'Proof accepted' : 'Proof rejected', '<p>' + (ev.ok ? 'Statement proven: ' + esc(ev.statement) + '. Name, birth date and ID number stayed in the wallet.' : esc(ev.error)) + '</p>', ev.ms);
    if (ev.ok) pending('Paying over x402');
  } else if (k === 'payment_required') {
    add('', 'HTTP 402: payment required', '<p>' + ev.amount_ccd + ' CCD to ' + acctLink(ev.payTo) + (ev.payToMatchesBadge ? ', the wallet named in the store\'s badge.' : ', which is NOT the wallet in the store\'s badge.') + ' Fees paid by ' + acctLink(ev.sponsor) + '.</p>', ev.ms);
    pending('Settling on Concordium (waits for finality)');
  } else if (k === 'paid') {
    const r = ev.receipt;
    add('', 'Paid and recorded', '<div class="receipt"><dl><dt>Paid</dt><dd>' + r.amount_ccd + ' CCD (' + eur(r.total_eur) + ')</dd><dt>Payment</dt><dd class="tx">' + txLink(r.payment_tx) + '</dd>' + (r.vra_tx ? '<dt>Age request</dt><dd class="tx">' + txLink(r.vra_tx) + '</dd>' : '') + '<dt>' + (r.record_kind === 'VAA' ? 'Audit record' : 'Receipt') + '</dt><dd class="tx">' + txLink(r.record_tx) + '</dd><dt>Age proven</dt><dd>' + (r.min_age ? r.min_age + '+' : 'not needed') + '</dd><dt>Buyer fee</dt><dd>0 CCD (sponsored)</dd></dl></div>', ev.ms);
  } else if (k === 'done') {
    $('#logTitle').textContent = 'Bought in ' + ev.seconds + ' s';
  } else if (k === 'stop' || k === 'error') {
    add('bad', k === 'stop' ? 'Stopped' : 'Something broke', '<p>' + esc(ev.reason) + (k === 'error' ? ' The public testnet node sometimes drops a call; send the agent again.' : '') + '</p>', ev.ms);
    $('#logTitle').textContent = k === 'stop' ? 'The agent stopped' : 'Run failed';
  }
}

init();
