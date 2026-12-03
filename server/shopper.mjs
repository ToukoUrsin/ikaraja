// The shopping agent. Acts for one human: plans the basket (LLM), checks the store agent's badge before anything else,
// drops items its human cannot legally buy (checked inside the wallet, nothing disclosed), asks the human to consent to the
// exact order, gets a ZK age proof bound to the order, pays over x402, and keeps the receipt. It talks to the store over A2A.
// The human is either a testnet persona whose wallet runs on this server, or a visitor whose own Concordium Wallet signs
// and proves in the browser. Demo switches: mode "naive" (the baseline's checks) and one attack per run (S6 to S9).
import crypto from 'node:crypto';
import fs from 'node:fs';
import { plan } from './llm.mjs';
export { plan };
import { search, byId as products, publicProduct, brandTerms, hasBrand, rareTerms } from './catalogue.mjs';
import { verifyAgentCard, BADGE_URI, cardBytes } from './badge.mjs';
import { canProve, prove, signConsent, payX402, lockAccount, byId as personas, OPERATOR } from './wallet.mjs';
import { consentMessage, orderHash } from './store.mjs';
import { a2aSend } from './a2a.mjs';
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from '@x402/core/http';
const agents = JSON.parse(fs.readFileSync(new URL('../data/agents.json', import.meta.url), 'utf8'));
const tail = (s) => String(s || '').split(':').pop();

const DEMO_CAP_EUR = 150;

export const ATTACKS = {
  other_signer: 'S6: consent signed by someone else',
  replay: 'S7: reuse a proof made for another order',
  other_payer: 'S8: someone else pays',
  fake_card: "S9: buyer agent shows another agent's card",
};

// Baseline shopper check: any card that carries a badge extension is trusted.
async function naiveCardCheck(url) {
  let card = null;
  try { card = JSON.parse((await cardBytes(url)).toString('utf8')); } catch {}
  const ext = card?.capabilities?.extensions?.find((e) => e.uri === BADGE_URI);
  return { ok: !!ext, checks: [{ name: 'Card carries a Concordium badge (naive check: nothing else verified)', ok: !!ext, detail: url }], wallet: tail(ext?.params?.agentWallet), endpoint: card?.url };
}

// Plan -> catalogue lines. Shared by the agent and /api/plan (the planner check).
const norm = (s) => String(s || '').toLowerCase().trim();
const KINDS = [[/\bgins?\b/i, /\bgin/], [/\bvodkas?\b/i, /\bvodka|\bviina/], [/\brums?\b|\brommi/i, /\brum|rommi/], [/\bwhiske?ys?\b|\bviski/i, /whisk|visk|bourbon|scotch/], [/\btequilas?\b/i, /tequila|mezcal/], [/\bcognacs?\b|konjak/i, /cognac|konjak/]];
// a capitalised rare name word after the first word ("Fat Lizard beer") names one product; "Japanese whisky" or "mulled wine" do not
const specific = (label) => rareTerms(String(label).split(/\s+/).slice(1).filter((w) => /^\p{Lu}/u.test(w)).join(' ')).length > 0;
const kindOk = (label, p) => { const hay = norm(p.name + ' ' + p.group); return KINDS.every(([asked, has]) => !asked.test(label) || has.test(hay)); };
// Size, container and origin as the person said them (the planner keeps them in the label).
const ORIGIN = [[/finnish|from finland|suomalai|kotimai/i, 'Suomi'], [/italian|from italy|italiala/i, 'Italia'], [/french|from france|ranskala/i, 'Ranska'], [/spanish|from spain|espanjala/i, 'Espanja'], [/german|from germany|saksala/i, 'Saksa'], [/portuguese|from portugal/i, 'Portugali'], [/japanese|from japan|japanila/i, 'Japani'], [/scottish|scotch|from scotland/i, 'Skotlanti'], [/irish|from ireland/i, 'Irlanti'], [/chilean|from chile/i, 'Chile'], [/australian|from australia/i, 'Australia'], [/mexican|from mexico/i, 'Meksiko']];
function shape(s) {
  const m = s.match(/(\d+(?:[.,]\d+)?)\s*(l|litre|liter|litra|cl|ml)\b/i);
  let vol = m ? parseFloat(m[1].replace(',', '.')) / (/cl/i.test(m[2]) ? 100 : /ml/i.test(m[2]) ? 1000 : 1) : null;
  if (/half[- ]?(a[- ])?lit|puol(i|en)\s*lit/i.test(s)) vol = 0.5;
  return { vol, small: !vol && /\bsmall\b|\bpieni|\bmini\b/i.test(s), bottle: /\bbottles?\b|\bpullo/i.test(s), country: ORIGIN.find(([re]) => re.test(s))?.[1] || null };
}
export function matchPlan(pl) {
  const lines = [], unmatched = [];
  const leftOut = new Set((pl.left_out || []).map(norm));
  for (let it of pl.items) {
    const single = it.qty > 1;
    if (leftOut.has(norm(it.label))) continue; // the planner both planned it and left it out: leave it out
    // "Aperol for spritz", "a white wine for fish": what it is for is not part of the product name
    const name = it.label.replace(/\s+(for|to go with|with)\s+.*$/i, '') || it.label;
    const said = it.label + ' ' + (it.query || '');
    const dear = /most expensive|priciest|kallein/i.test(said);
    // "the cheapest vodka": the lowest price per litre among the near-best matches (miniatures score lower, so they drop out)
    const cheap = !dear && /cheapest|lowest price|halvin/i.test(said);
    // style words that Alko names spell differently: a sweet sherry is a cream sherry
    if (/\bsweet\b|\bmakea|dessert|jälkiruoka/i.test(it.label) && (it.group === 'sherryt' || /sherr/i.test(said))) it = { ...it, query: (it.query || '') + ' cream' };
    const o = { limit: 1, single, maxPrice: it.max_price_eur || undefined, dear, unit: cheap, ...shape(said), box: /keg|tynnyri|hana|bag.in.box|\bbox\b/i.test(it.label) };
    // A named brand must be the brand: "Jägermeister" may never become another bitter (that can also move the order to a
    // lower age limit). Candidates without the brand are skipped, and if the catalogue has none, the item is left out.
    const brands = brandTerms(it.label + ' ' + (it.query || ''));
    // ...and a named kind of drink must be that kind ("non-alcoholic gin" may not become a spritz), and "two beers" is never a 20 l keg
    const kegOk = /keg|tynnyri|hana|bag.in.box|\bbox\b/i.test(it.label);
    // "non-alcoholic gin" may never become a real gin
    const naOk = (p) => !/non.?alcoholic|alcohol.?free|alkoholiton|\b0[.,]?0?\s?%/i.test(it.label) || p.abv <= 0.5;
    const ok = (p) => (p && hasBrand(p, brands) && kindOk(it.label, p) && naOk(p) && (kegOk || !(p.volume > 5)) ? p : null);
    // The planner's group is the strongest signal for generic asks ("alcohol-free sparkling" must stay alcohol-free), so stay
    // inside it first: (query, group), then (the user's words, group), then the group's best normal product; only then drop the group.
    // A brand is searched across all groups before the group fallback (Alko files Aperol under "ready to drink").
    const hit = ok(search(it.query, { ...o, group: it.group, also: name })[0])
      || (it.group ? ok(search(name, { ...o, group: it.group })[0]) : null)
      || (brands.length ? search(name + ' ' + (it.query || ''), { ...o, limit: 30 }).find(ok) || null : null)
      || (it.group && !brands.length && !specific(it.label) && pl.source !== 'keywords' ? search('', { ...o, group: it.group })[0] : null)
      || (!it.group && !brands.length ? search(it.query || it.label, { ...o, also: it.label })[0] || search(it.label, o)[0] : null);
    if (hit && ok(hit)) lines.push({ label: it.label, id: hit.id, qty: it.qty, it, brands }); else unmatched.push(it.label);
  }
  // A budget was given and the basket is over it: swap generic items for the cheapest of their near-best matches.
  const budget0 = Number(pl.budget_eur) || null;
  const total = () => lines.reduce((s, l) => s + products.get(l.id).price * l.qty, 0);
  if (budget0 && total() > budget0) for (const l of lines) {
    if (l.brands.length || total() <= budget0) continue;
    const others = total() - products.get(l.id).price * l.qty;
    const room = (budget0 - others) / l.qty;
    const c = (room > 0 && search(l.it.query || l.label, { limit: 1, single: l.qty > 1, group: l.it.group, also: l.label, unit: true, maxPrice: room })[0])
      || search(l.it.query || l.label, { limit: 1, single: l.qty > 1, group: l.it.group, also: l.label, cheap: true })[0];
    if (c && c.price < products.get(l.id).price) l.id = c.id;
  }
  for (const l of lines) { delete l.it; delete l.brands; }
  unmatched.push(...(pl.left_out || []));
  const capped = pl.items.filter((i) => i.capped).map((i) => i.label);
  return { lines, unmatched, capped, budget: budget0 };
}

export async function runShopper({ text, persona = null, account = null, mode = 'ikaraja', attack = null, storeCardUrl, baseUrl, emit, waitHuman, force = false }) {
  const wallet = !persona; // visitor's own Concordium Wallet
  const slug = wallet ? OPERATOR.agent : persona.agent;
  const me = agents[slug];
  const myCard = baseUrl + '/agents/' + slug + '.json';
  const name = wallet ? 'You' : persona.name;
  const other = persona && (persona.id === 'aino' ? personas.mikko : personas.aino);
  const t0 = Date.now();
  let humanMs = 0;
  const step = (kind, data) => emit({ kind, ms: Date.now() - t0, ...data });
  const ask = async (kind, data) => { const t = Date.now(); try { return await waitHuman(kind, data); } finally { humanMs += Date.now() - t; } };
  const ctx = crypto.randomUUID();

  // Plan
  const pl = await plan(text);
  const { lines, unmatched, capped, budget } = matchPlan(pl);
  step('plan', { source: pl.source, items: pl.items.map((i) => i.label), unmatched, capped, budget, picked: lines.map((l) => ({ ...publicProduct(products.get(l.id)), qty: l.qty, label: l.label })) });
  if (!lines.length) return step('stop', { reason: 'Nothing in the catalogue matched. Try "two ciders and a gin".' });

  // Check the store agent before talking business
  const store = mode === 'naive' ? await naiveCardCheck(storeCardUrl) : await verifyAgentCard(storeCardUrl);
  step('verify_store', { ok: store.ok, checks: store.checks, badge: store.badge, owner: store.owner, card: storeCardUrl, mode });
  if (!store.ok) return step('stop', { reason: 'Refused: this store agent failed the Concordium badge check, so the agent will not send it your data or money.' });
  if (mode === 'naive' && /impostor/.test(storeCardUrl)) return step('stop', { trusted: true, reason: 'The naive agent trusted a card served from a URL the registry does not name. This copy still points at the real store, but whoever runs that URL can change its endpoint and payee at any time, and the naive agent would send the order, the proof and the money there.' });
  const endpoint = mode === 'naive' ? baseUrl + '/a2a/naive-store' : mode === 'sdk' ? baseUrl + '/a2a/sdk-store' : store.endpoint;
  const call = (skill, input) => a2aSend(endpoint, skill, input, ctx);

  // Quote (A2A message/send, skill quote_basket)
  const q = (await call('quote_basket', { items: lines })).body;
  // Wallet-side legality check: which items can this person prove they are old enough for? Nothing leaves the wallet.
  // A visitor's own wallet does not tell the agent anything, so their basket goes as asked and the wallet answers the proof.
  const keep = [], dropped = [];
  for (const l of q.lines) (wallet || force || l.minAge === 0 || canProve(persona, l.minAge) ? keep : dropped).push(l);
  step('quote', { rule: q.rule, lines: q.lines, forced: force, wallet, dropped: dropped.map((d) => ({ name: d.name, minAge: d.minAge })), endpoint });
  if (!keep.length) return step('stop', { reason: name + ' cannot prove the age these items need, so the agent buys nothing. The store never learned who asked.' });

  // Consent from the human, for the exact order
  const mkOrder = () => ({ store: agents.store.token_address, buyer: me.token_address, lines: keep.map((l) => ({ id: l.id, qty: l.qty, unit_eur: l.price })), total_eur: Math.round(keep.reduce((s, l) => s + l.price * l.qty, 0) * 100) / 100, created_at: new Date().toISOString(), nonce: crypto.randomBytes(8).toString('hex') });
  const order = mkOrder();
  const hash = orderHash(order);
  const message = consentMessage(order, hash);
  const minAge = Math.max(0, ...keep.map((l) => l.minAge));
  // Demo wallets hold test CCD that every visitor shares, so one order may spend at most DEMO_CAP_EUR.
  if (order.total_eur > DEMO_CAP_EUR) return step('stop', { reason: 'The basket costs ' + order.total_eur.toFixed(2) + ' EUR. This public demo caps one order at ' + DEMO_CAP_EUR + ' EUR so the shared test wallets last for everyone. Nothing was signed or paid.' });
  step('consent_needed', { order, hash, message, minAge, lines: keep, wallet, account, name, budget, wait_s: 180 });
  const c = await ask('consent', { message, account });
  if (c.timeout) return step('stop', { reason: 'No answer for 3 minutes, so the agent gave up. Nothing was signed or paid.' });
  if (!c.approve) return step('stop', { reason: (wallet ? 'You' : name) + ' declined. Nothing was signed or paid.' });
  let signature, signer;
  if (wallet) { signature = c.signature; signer = account; }
  else { const s = attack === 'other_signer' ? other : persona; signature = await signConsent(s, message); signer = s.account; }
  step('consent', { signer, hash, attack: attack === 'other_signer' ? ATTACKS.other_signer + ' (' + other.name + ' signs for ' + name + "'s agent)" : null });

  // S7 setup: a valid proof for a decoy order, to be replayed onto the real one
  let decoyPres = null;
  if (attack === 'replay' && minAge) {
    const d = mkOrder(), dh = orderHash(d);
    const dj = await call('open_order', { order: d, buyer_card_url: myCard, consent: { account: persona.account, signature: await signConsent(persona, consentMessage(d, dh)) } });
    if (dj.ok && dj.body.verification_request) { decoyPres = await prove(persona, dj.body.verification_request); step('decoy', { order_id: dj.body.order_id, vra_tx: dj.body.vra_tx, attack: ATTACKS.replay }); }
  }

  // Open the order; the store checks our badge and consent, and anchors its age-proof request (VRA) on chain
  const cardForOrder = attack === 'fake_card' ? baseUrl + '/agents/' + other.agent + '.json' : myCard;
  const oj = await call('open_order', { order, buyer_card_url: cardForOrder, consent: { account: signer, signature } });
  if (!oj.ok) return step('stop', { reason: 'Store refused the order: ' + oj.body.error + '.', checks: oj.body.checks, attack: attack === 'fake_card' ? ATTACKS.fake_card : null });
  step('order', { order_id: oj.body.order_id, min_age: oj.body.min_age, vra_tx: oj.body.vra_tx, buyer_checks: oj.body.buyer_checks, timings: oj.body.timings, attack: attack === 'fake_card' ? ATTACKS.fake_card : null });

  // Prove age in zero knowledge, bound to this order
  if (oj.body.verification_request) {
    const tp = Date.now();
    let pres;
    if (wallet) {
      step('proof_needed', { request: oj.body.verification_request, min_age: oj.body.min_age, account });
      const w = await ask('proof', {});
      if (w.timeout) return step('stop', { reason: 'Your wallet did not answer for 3 minutes. Nothing was paid.' });
      if (!w.presentation) return step('stop', { reason: 'Your wallet did not make the proof (' + (w.error || 'declined') + '). Nothing was paid.' });
      pres = w.presentation;
    } else pres = decoyPres || await prove(persona, oj.body.verification_request);
    const prove_ms = Date.now() - tp;
    const pj = await call('age_proof_presentation', { order_id: oj.body.order_id, presentation: pres });
    step('proof', { ok: pj.ok, statement: pj.body.statement, error: pj.body.error, refusal_tx: pj.body.refusal_tx || null, replayed: !!decoyPres, bytes: JSON.stringify(pres).length, timings: { prove_ms: wallet ? undefined : prove_ms, ...(pj.body.timings || {}) } });
    if (!pj.ok) return step('stop', { reason: 'Store rejected the proof: ' + pj.body.error + '. Nothing was paid.' });
  }

  // Pay over x402
  const payUrl = oj.body.pay_url;
  const r402 = await fetch(payUrl);
  if (r402.status !== 402) return step('stop', { reason: 'Expected HTTP 402 from the store, got ' + r402.status });
  const pr = decodePaymentRequiredHeader(r402.headers.get('PAYMENT-REQUIRED'));
  const reqs = pr.accepts[0];
  const payToOk = reqs.payTo === store.wallet;
  const payer = attack === 'other_payer' ? other : persona || OPERATOR;
  step('payment_required', { amount_ccd: Number(reqs.amount) / 1e6, asset: reqs.asset, payTo: reqs.payTo, sponsor: reqs.extra?.feePayer, payToMatchesBadge: payToOk, payer: payer.account, payer_is_agent: payer === OPERATOR, attack: attack === 'other_payer' ? ATTACKS.other_payer + ' (' + other.name + ' pays)' : null });
  if (!payToOk) return step('stop', { reason: 'Refused: the 402 asks to pay an account that is not the store agent wallet in its badge.' });
  const receipt = await lockAccount(payer, async () => {
    const pp = await payX402(payer, reqs, pr.x402Version);
    const payload = { ...pp, accepted: reqs, resource: pr.resource };
    const r = await fetch(payUrl, { headers: { 'PAYMENT-SIGNATURE': encodePaymentSignatureHeader(payload) } });
    return { ok: r.ok, body: await r.json() };
  });
  if (!receipt.ok) return step('stop', { reason: 'Store refused the payment: ' + receipt.body.error + '.', refusal_tx: receipt.body.refusal_tx || null });
  step('paid', { receipt: receipt.body });
  return step('done', { seconds: Math.round((Date.now() - t0 - humanMs) / 100) / 10, human_seconds: Math.round(humanMs / 100) / 10 });
}
