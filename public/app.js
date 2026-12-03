const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const EXP = 'https://ccdexplorer.io/testnet';
const txLink = (h, label) => h ? '<a href="' + EXP + '/transaction/' + esc(h) + '" target="_blank" rel="noopener">' + esc(label || h.slice(0, 10) + '…' + h.slice(-6)) + '</a>' : '';
const acctLink = (a) => a ? '<a href="' + EXP + '/account/' + esc(a) + '" target="_blank" rel="noopener">' + esc(a.slice(0, 6) + '…' + a.slice(-4)) + '</a>' : '';
const eur = (n) => '€' + Number(n).toFixed(2);
const ageTag = (a) => '<span class="age a' + a + '">' + (a ? a + '+' : 'any age') + '</span>';
const fmtMs = (ms) => (ms / 1000).toFixed(1) + ' s';
const CHIPS = ['Two ciders and a gin for Saturday', 'A bottle of whisky for my dad', 'Six lagers and a red wine under 15 euros', 'Alcohol-free bubbly for a party'];
const WALLET_URL = 'https://chromewebstore.google.com/detail/concordium-wallet/mnnkpffndmickbiakofclnpoiajlegmg';

let state = null, persona = null, es = null, busy = false, followLog = false, walletApi = null;
// New steps scroll into view while a run goes, until the reader scrolls on their own.
for (const t of ['wheel', 'touchmove', 'keydown']) addEventListener(t, () => { followLog = false; }, { passive: true });

// The Concordium Wallet extension injects window.concordium a moment after the page loads.
async function findWallet() {
  for (let i = 0; i < 20 && !window.concordium; i++) await new Promise((r) => setTimeout(r, 150));
  walletApi = window.concordium || null;
  return walletApi;
}

async function init() {
  try { state = await (await fetch('/api/state')).json(); } catch { $('#formErr').hidden = false; $('#formErr').textContent = 'The demo server did not answer. Reload in a moment.'; return; }
  const box = $('#personas');
  box.innerHTML = state.personas.map((p) => '<button type="button" class="persona" role="radio" aria-checked="false" data-id="' + esc(p.id) + '"><b>' + esc(p.name) + '</b><span>' + esc(p.note) + '</span><span class="yrs">age ' + esc(p.age) + '</span></button>').join('') +
    '<button type="button" class="persona you" role="radio" aria-checked="false" data-id="wallet"><b>You</b><span>Your own Concordium Wallet</span><span class="yrs">your age</span></button>';
  box.addEventListener('click', (e) => { const b = e.target.closest('.persona'); if (b) pick(b.dataset.id); });
  $('#chips').innerHTML = CHIPS.map((c) => '<button type="button" class="chip">' + esc(c) + '</button>').join('');
  $('#chips').addEventListener('click', (e) => { const c = e.target.closest('.chip'); if (c) { $('#ask').value = c.textContent; $('#ask').focus(); } });
  $('#attack').innerHTML = '<option value="">None</option>' + Object.entries(state.attacks || {}).map(([k, v]) => '<option value="' + esc(k) + '">' + esc(v) + '</option>').join('');
  const c = state.catalogue;
  if (c && c.total) $('#fact').innerHTML = '<strong>' + c.age20.toLocaleString('en') + '</strong> of <strong>' + c.total.toLocaleString('en') + '</strong> real Alko products are over 22% ABV, so Finnish law sets the age limit at 20, not 18. A flat "18+" gate sells all of them to 18- and 19-year-olds.';
  const h = state.numbers?.headline;
  if (h) { const f2 = $('#fact2'); f2.hidden = false; f2.innerHTML = 'Measured live on testnet: Ikäraja handles <strong>' + h.ikaraja_correct + ' of ' + h.scenarios + '</strong> age and attack scenarios' + (h.repeats_per_scenario > 1 ? ' (each run ' + h.repeats_per_scenario + ' times, every run counted)' : '') + '; the naive baseline, run on the same inputs, <strong>' + h.baseline_correct + ' of ' + h.scenarios + '</strong>' + (h.sdk_only_correct != null ? ', and the same store trusting only the SDK\'s proof check, <strong>' + h.sdk_only_correct + ' of ' + h.scenarios + '</strong>' : '') + '. Try any of them below. <a href="https://github.com/ToukoUrsin/ikaraja/blob/main/numbers.json">Results</a>'; }
  $('#links').innerHTML = 'On chain: store agent ' + acctLink(state.store.account) + ' (badge ' + esc(state.store.badge) + ', <a href="' + esc(state.store.card) + '" target="_blank" rel="noopener">A2A card</a>), fee sponsor ' + acctLink(state.store.sponsor) + ', open shopping agent ' + acctLink(state.open_agent?.account) + ' (<a href="' + esc(state.open_agent?.card) + '" target="_blank" rel="noopener">card</a>).';
  $('#runForm').addEventListener('submit', submit);
  $('#ask').value = sessionStorage.getItem('ask') || '';
  pick(sessionStorage.getItem('persona') || 'aino');
  const rid = new URLSearchParams(location.search).get('run');
  if (rid) follow(rid); else showLast();
}

async function pick(id) {
  persona = id === 'wallet' ? { id: 'wallet', name: 'You' } : (state.personas.find((p) => p.id === id) || state.personas[0]);
  sessionStorage.setItem('persona', persona.id);
  // a finished run's log belongs to whoever ran it: picking someone else clears it
  if (!busy && !$('#log').hidden && document.readyState === 'complete') { es?.close(); $('#log').hidden = true; if (location.search) history.pushState(null, '', '/'); showLast(); }
  for (const b of document.querySelectorAll('.persona')) b.setAttribute('aria-checked', String(b.dataset.id === persona.id));
  const w = persona.id === 'wallet';
  $('#attack').disabled = w; $('#force').disabled = w;
  if (w) { $('#attack').value = ''; $('#force').checked = false; }
  const hint = $('#who');
  if (!w) { hint.innerHTML = 'Testnet personas. Their identities were issued by Concordium\'s testnet identity provider with attributes we chose; their wallets run on this server.'; return; }
  hint.innerHTML = 'Looking for the Concordium Wallet extension…';
  const api = await findWallet();
  if (persona.id !== 'wallet') return;
  hint.innerHTML = api
    ? 'Found your Concordium Wallet. Set it to <b>testnet</b> with an identity and an account. You sign the consent and make the age proof in your wallet; the open shopping agent pays from its own test budget, so your account needs no CCD.'
    : 'Needs the <a href="' + WALLET_URL + '" target="_blank" rel="noopener">Concordium Wallet</a> for Chrome, set to testnet, with an identity from the testnet identity provider (it takes about two minutes and no documents). Then reload this page.';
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
    const f = new FormData($('#runForm'));
    const body = { persona: persona.id, text, store: f.get('store'), mode: f.get('mode'), attack: f.get('attack') || null, force: $('#force').checked, client_key: crypto.randomUUID?.() || String(Math.random()) };
    if (persona.id === 'wallet') {
      const api = await findWallet();
      if (!api) throw new Error('No Concordium Wallet found in this browser. To use your own: install Concordium Wallet for Chrome, switch it to Testnet, create an identity with Concordium\'s testnet identity provider and an account, then reload. The open agent pays, so your account needs no CCD.');
      body.account = await api.connect().catch((x) => { throw new Error('Your wallet did not connect: ' + (x?.message || x)); });
      if (!body.account) throw new Error('Your wallet did not share an account. Open it, pick a testnet account and try again.');
    }
    sessionStorage.setItem('ask', text);
    const r = await fetch('/api/runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || 'The server refused the run.');
    localStorage.setItem('tok:' + j.id, j.token);
    if (body.account) sessionStorage.setItem('acct:' + j.id, body.account);
    sessionStorage.setItem('lastRun', j.id);
    history.pushState(null, '', '?run=' + j.id);
    follow(j.id);
  } catch (x) { err.hidden = false; err.textContent = x.message; setBusy(false); }
}

addEventListener('popstate', () => { const rid = new URLSearchParams(location.search).get('run'); if (rid) follow(rid); else { es?.close(); $('#log').hidden = true; setBusy(false); showLast(); } });
// Back from a run: the run goes on on the server, so offer the way back to it.
async function showLast() { const id = sessionStorage.getItem('lastRun'), el = $('#last'); if (!id || !el) return; const st = await fetch('/api/runs/' + encodeURIComponent(id)).then((r) => (r.ok ? r.json() : null)).catch(() => null); if (!st) return; el.hidden = false; el.innerHTML = (st.done ? 'Your last run has finished.' : 'Your last run goes on without this page.') + ' <a href="?run=' + encodeURIComponent(id) + '">Open it again</a>.'; el.querySelector('a').onclick = (e) => { e.preventDefault(); history.pushState(null, '', '?run=' + id); el.hidden = true; follow(id); }; }

// The token that lets this browser answer a run's consent; kept across reloads and new tabs.
const tok = (id) => localStorage.getItem('tok:' + id) || sessionStorage.getItem('tok:' + id);
let retries = 0;

async function follow(id, again = false) {
  if (!again) retries = 0;
  es?.close();
  $('#steps').innerHTML = '';
  $('#log').hidden = false;
  $('#logTitle').textContent = 'The agent at work';
  const mine = !!tok(id);
  setBusy(mine);
  pending('Planning the basket');
  // A run opened from a link (or after the tab lost its token) is only watched: show it with its own persona, keep the form free.
  const j = await fetch('/api/runs/' + id).then((r) => r.ok && r.json()).catch(() => null);
  if (j?.text && !$('#ask').value) $('#ask').value = j.text;
  if (j?.persona && j.persona !== persona?.id && (j.persona === 'wallet' || state.personas.some((p) => p.id === j.persona))) await pick(j.persona);
  es = new EventSource('/api/runs/' + id + '/events');
  let ended = false;
  const seen = [];
  es.onmessage = (m) => { retries = 0; const ev = JSON.parse(m.data); seen.push(ev); render(ev, id, seen); if (['done', 'stop', 'error'].includes(ev.kind)) { ended = true; es.close(); setBusy(false); } };
  es.onerror = () => {
    if (ended) return;
    es.close();
    // A dropped stream (phone switching networks, a proxy timeout) reconnects by itself: the server replays the run from the start.
    fetch('/api/runs/' + id).then((r) => {
      if (r.status === 404) { setBusy(false); clearPending(); $('#logTitle').textContent = 'Run not found'; add('bad', 'This run is gone', '<p>The demo server restarted or the run is over an hour old. Start a new one above.</p>'); }
      else if (retries++ < 8) setTimeout(() => follow(id, true), Math.min(1000 * retries, 5000));
      else { setBusy(false); clearPending(); add('bad', 'Connection lost', '<p>Reload the page to pick the run up again.</p>'); }
    }, () => (retries++ < 8 ? setTimeout(() => follow(id, true), Math.min(1000 * retries, 5000)) : null));
  };
  if (!again) $('#log').scrollIntoView({ behavior: smooth(), block: 'start' });
  followLog = true;
}
const smooth = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

function clearPending() { $('#steps .step.wait:not(.ask)')?.remove(); }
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
const attackNote = (a) => a ? '<p class="attack">Attack: ' + esc(a) + '</p>' : '';
const post = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
// Old human-step events replayed after a reload must not ask again: if more events follow right away, it was answered.
const answeredLater = (seen, ev, li) => setTimeout(() => { if (seen[seen.length - 1] !== ev) { const b = li.querySelector('.btns, .consent > p.meta'); if (b) b.outerHTML = '<p class="meta">Answered.</p>'; li.classList.remove('wait', 'ask'); } }, 500);

function render(ev, runId, seen) {
  clearPending();
  const k = ev.kind, token = tok(runId);
  const who = ev.wallet || persona?.id === 'wallet' ? 'your wallet' : esc(persona?.name || 'the buyer');
  if (k === 'plan') {
    add('', 'Planned the basket', '<p>' + (ev.source === 'keywords' ? 'Matched by keywords (language model not used)' : ev.source === 'cache' ? 'Planned by the language model (cached plan)' : 'Planned by the language model') + ' against the Alko catalogue.</p>' +
      '<table class="lines">' + ev.picked.map((p) => '<tr><td>' + p.qty + ' × <a href="' + esc(p.url) + '" target="_blank" rel="noopener">' + esc(p.name) + '</a>' + ageTag(p.minAge) + '<span class="meta">' + esc(p.group) + ' · ' + p.abv + '% · ' + p.volume + ' l' + (p.label && !fold(p.name).includes(fold(p.label)) ? ' · for “' + esc(p.label) + '”' : '') + '</span></td><td>' + eur(p.price * p.qty) + '</td></tr>').join('') + '</table>' + (ev.unmatched?.length ? '<p class="meta">Not in the Alko catalogue as asked, left out: ' + ev.unmatched.map(esc).join(', ') + '.</p>' : '') + (ev.capped?.length ? '<p class="meta">At most 12 of one item per order: ' + ev.capped.map(esc).join(', ') + ' capped at 12.</p>' : '') + (ev.budget ? '<p class="meta">Your budget: ' + eur(ev.budget) + '.</p>' : ''), ev.ms);
    pending('Checking the store agent\'s badge');
  } else if (k === 'verify_store') {
    add(ev.ok ? '' : 'bad', ev.mode === 'naive' ? (ev.ok ? 'Naive check: the card has a badge' : 'Naive check failed') : ev.ok ? 'Store agent is the real Kellari' : 'Store agent failed the badge check', checks(ev.checks), ev.ms);
    if (ev.ok) pending('Asking for a quote over A2A');
  } else if (k === 'quote') {
    const dropped = ev.dropped || [];
    add('', 'Got a quote', '<p>' + esc(ev.rule) + ' <span class="meta">A2A message/send, skill quote_basket.</span></p>' + (dropped.length ? '<p>The wallet checked locally and ' + who + ' cannot prove the age for ' + dropped.length + ' product' + (dropped.length > 1 ? 's' : '') + ', so the agent drops ' + (dropped.length > 1 ? 'them' : 'it') + ' before asking for the age proof. The store quoted the whole basket but never learns why a product was dropped or anything about the person.</p>' : '') + (ev.forced ? '<p>Wallet check skipped: the whole basket goes to the store.</p>' : '') + (ev.wallet ? '<p>Your wallet tells the agent nothing about you, so the whole basket goes to the store and your wallet answers its age request.</p>' : '') +
      '<table class="lines">' + ev.lines.map((l) => '<tr class="' + (dropped.some((d) => d.name === l.name) ? 'out' : '') + '"><td>' + l.qty + ' × ' + esc(l.name) + ageTag(l.minAge) + '</td><td>' + eur(l.price * l.qty) + '</td></tr>').join('') + '</table>', ev.ms);
  } else if (k === 'consent_needed') {
    const live = !!token;
    const li = add('wait ask', 'Your consent', '<div class="consent"><p>The agent wants to buy ' + ev.lines.map((l) => l.qty + ' × ' + esc(l.name)).join(', ') + ' for <b>' + eur(ev.order.total_eur) + '</b>' + (ev.minAge ? ', with proof of age ' + ev.minAge + '+' : '') + '. ' + (ev.wallet ? 'Your wallet signs this text with your account key:' : 'Approving signs this with ' + esc(ev.name || persona?.name || 'the') + '\'s account key:') + '</p>' + (ev.budget && ev.order.total_eur > ev.budget ? '<p class="err">This is ' + eur(ev.order.total_eur - ev.budget) + ' over the ' + eur(ev.budget) + ' you asked for.</p>' : '') + '<code>' + esc(ev.message) + '</code>' + (live ? '<div class="btns"><button class="yes" type="button">' + (ev.wallet ? 'Sign in my wallet' : 'Approve and sign') + '</button><button class="no" type="button">Decline</button></div><p class="meta">The agent waits ' + Math.round((ev.wait_s || 180) / 60) + ' minutes for your answer.</p>' : '<p class="meta">Only the page that started this run can answer this.</p>') + '</div>', ev.ms);
    li.querySelectorAll('.consent button').forEach((b) => b.addEventListener('click', async () => {
      li.querySelectorAll('.consent button').forEach((x) => (x.disabled = true));
      const approve = b.classList.contains('yes');
      let signature;
      if (approve && ev.wallet) {
        try { signature = await (await findWallet()).signMessage(ev.account, ev.message); }
        catch (x) { li.querySelector('.btns').insertAdjacentHTML('beforebegin', '<p class="err">Your wallet did not sign: ' + esc(x?.message || x) + '</p>'); li.querySelectorAll('.consent button').forEach((y) => (y.disabled = false)); return; }
      }
      const r = await post('/api/runs/' + runId + '/consent', { token, approve, signature });
      li.querySelector('.btns').outerHTML = '<p>' + (r.ok ? (approve ? 'Signed.' : 'Declined.') : 'Already answered.') + '</p>'; li.querySelector('.consent > p.meta')?.remove();
      li.classList.remove('wait', 'ask');
      if (approve && r.ok) pending('Opening the order');
    }));
    answeredLater(seen, ev, li);
  } else if (k === 'consent') {
    $('#steps .step.ask')?.classList.remove('wait', 'ask');
    add(ev.attack ? 'warn' : '', 'Signed the consent', attackNote(ev.attack) + '<p class="tx">Order hash ' + esc(ev.hash.slice(0, 16)) + '… signed by ' + acctLink(ev.signer) + '</p>', ev.ms);
    pending('Store checks the shopping agent and anchors its age request (waits for testnet finality)');
  } else if (k === 'decoy') {
    add('warn', 'Made a valid proof for a different order', attackNote(ev.attack) + '<p class="tx">Decoy order ' + esc(ev.order_id.slice(0, 12)) + '…, its age request ' + txLink(ev.vra_tx) + '</p>', ev.ms);
    pending('Opening the real order');
  } else if (k === 'order') {
    add('', ev.min_age ? 'Store asked for proof of ' + ev.min_age + '+' : 'Store opened the order', attackNote(ev.attack) + checks(ev.buyer_checks || []) + (ev.vra_tx ? '<p class="tx">Verification request anchored: ' + txLink(ev.vra_tx) + '</p>' : '<p>No age-restricted items, so no proof needed.</p>'), ev.ms);
    pending(ev.min_age ? 'Proving age in zero knowledge' : 'Paying');
  } else if (k === 'proof_needed') {
    const li = add('wait ask', 'Prove your age in your wallet', '<div class="consent"><p>The store asks for proof that you are ' + ev.min_age + ' or older, bound to this order. Your wallet shows the request; approve it there. Only the yes-or-no statement leaves the wallet.</p><div class="btns"><button class="yes" type="button">Open the proof in my wallet</button><button class="no" type="button">Decline</button></div></div>', ev.ms);
    const send = async (body) => { const r = await post('/api/runs/' + runId + '/presentation', { token, ...body }); li.querySelector('.btns')?.remove(); li.classList.remove('wait', 'ask'); if (r.ok && body.presentation) pending('Store checks your proof'); };
    const ask = async () => {
      li.querySelectorAll('.consent button').forEach((x) => (x.disabled = true));
      try { const p = await (await findWallet()).requestVerifiablePresentationV1(ev.request); await send({ presentation: p.toJSON ? p.toJSON() : p }); }
      catch (x) { await send({ error: String(x?.message || x || 'declined') }); }
    };
    li.querySelector('.yes').addEventListener('click', ask);
    li.querySelector('.no').addEventListener('click', () => send({ error: 'declined' }));
    if (!token) li.querySelector('.btns').outerHTML = '<p class="meta">Only the page that started this run can answer this.</p>';
    answeredLater(seen, ev, li);
  } else if (k === 'proof') {
    $('#steps .step.ask')?.classList.remove('wait', 'ask');
    add(ev.ok ? (ev.replayed ? 'warn' : '') : 'bad', ev.ok ? (ev.replayed ? 'Replayed proof accepted' : 'Proof accepted') : 'Proof rejected', '<p>' + (ev.ok ? 'Statement proven: ' + esc(ev.statement) + '. Name, birth date and ID number stayed in the wallet.' : esc(ev.error) + '.') + '</p>' + (ev.refusal_tx ? '<p class="tx">Refusal recorded on chain: ' + txLink(ev.refusal_tx) + '</p>' : ''), ev.ms);
    if (ev.ok) pending('Paying over x402');
  } else if (k === 'payment_required') {
    add(ev.attack ? 'warn' : '', 'HTTP 402: payment required', attackNote(ev.attack) + '<p>' + ev.amount_ccd + ' CCD to ' + acctLink(ev.payTo) + (ev.payToMatchesBadge ? ', the wallet named in the store\'s badge.' : ', which is NOT the wallet in the store\'s badge.') + ' Paid by ' + acctLink(ev.payer) + (ev.payer_is_agent ? ' (the agent\'s own wallet)' : '') + '; fees by the store\'s sponsor ' + acctLink(ev.sponsor) + '.</p>', ev.ms);
    pending('Settling on Concordium (waits for finality)');
  } else if (k === 'paid') {
    const r = ev.receipt;
    add(r.store_mode === 'naive' ? 'warn' : '', r.store_mode === 'naive' ? 'Sold by the naive store' : r.store_mode === 'sdk' ? 'Paid and recorded (SDK check only)' : 'Paid and recorded', '<div class="receipt"><dl><dt>Paid</dt><dd>' + r.amount_ccd + ' CCD (' + eur(r.total_eur) + ')</dd><dt>Payment</dt><dd class="tx">' + txLink(r.payment_tx) + '</dd>' + (r.vra_tx ? '<dt>Age request</dt><dd class="tx">' + txLink(r.vra_tx) + '</dd>' : '') + '<dt>' + (r.record_kind === 'VAA' ? 'Audit record' : 'Receipt') + '</dt><dd class="tx">' + txLink(r.record_tx) + '</dd><dt>Age proven</dt><dd>' + (r.min_age ? r.min_age + '+' : 'not needed') + '</dd><dt>Buyer fee</dt><dd>0 CCD (sponsored)</dd>' + (r.min_age ? '<dt>At the door</dt><dd>courier checks ID, ' + r.min_age + '+</dd>' : '') + '</dl></div>', ev.ms);
  } else if (k === 'done') {
    $('#logTitle').textContent = 'Bought in ' + ev.seconds + ' s' + (ev.human_seconds >= 1 ? ' (plus ' + Math.round(ev.human_seconds) + ' s waiting for you)' : '');
  } else if (k === 'stop' || k === 'error') {
    $('#steps .step.ask')?.classList.remove('wait', 'ask');
    add('bad', k === 'stop' ? (ev.trusted ? 'Trusted an impostor' : 'Stopped') : 'Something broke', attackNote(ev.attack) + '<p>' + esc(ev.reason) + (k === 'error' ? ' The public testnet node sometimes drops a call; send the agent again.' : '') + '</p>' + (ev.checks ? checks(ev.checks) : '') + (ev.refusal_tx ? '<p class="tx">Refusal recorded on chain: ' + txLink(ev.refusal_tx) + '</p>' : ''), ev.ms);
    $('#logTitle').textContent = k === 'stop' ? 'The agent stopped' : 'Run failed';
  }
}

init();
