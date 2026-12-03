// Planner check: does the shopping agent turn free text into the right basket? Requests and expected categories were
// written by the builder (not an outside set). Each request goes to the live app's /api/plan (planner + catalogue match,
// no chain, no money). A request passes when every expected item is matched in an allowed Alko group with the expected
// quantity (Alko's own grouping counts: it files Koskenkorva Viina under "vodka"), nothing extra is added, non-drinks are left out, and budgets and caps are noticed.
//   node scripts/plan-eval.mjs [base_url]   -> writes evidence/plan-eval.json
import fs from 'node:fs';
import { STRANGERS, grade } from './strangers.mjs';
const BASE = process.argv[2] || 'https://hk-concordium-trusted-age.fly.dev';
// HELDOUT was written after the first run of CASES and never used to tune the planner or the search.
const HELDOUT = [["a crate of beer for the sauna",[[["oluet"],null]]],["one Lapin Kulta and one Karhu",[[["oluet"],1],[["oluet"],1]]],["a bottle of Chianti",[[["punaviinit"],1]]],["sauvignon blanc, two bottles",[[["valkoviinit"],2]]],["three bottles of cava",[[["kuohuviinit"],3]]],["a gin for gin and tonics, and six tonics",[[["ginit"],1],[["mikserit","vedet, mehut ja muut alkoholittomat"],6]]],["some Japanese whisky",[[["mallasviskit","blended-viskit","viskit","amerikkalaiset viskit","muut viskit"],null]]],["kaksi siideriä ja yksi gin",[[["siiderit","alkoholittomat siiderit"],2],[["ginit"],1]]],["a bottle of vodka and a pizza",[[["vodka","maustetut vodkat"],1]],{"left_out":1}],["two pear ciders",[[["siiderit","alkoholittomat siiderit"],2]]],["a cheap red wine under 10 euros",[[["punaviinit"],1]]],["a rum for mojitos and some mint",[[["Tumma rommi","vaalea rommi","rommit"],1]],{"left_out":1}],["glögi",[[["glögit"],1]]],["a bottle of sake",[[["saket"],1]]],["twenty beers",[[["oluet"],12]],{"capped":1}],["alcohol-free beer, four cans",[[["alkoholittomat oluet"],4]]],["a bottle of champagne and flowers",[[["kuohuviinit"],1]],{"left_out":1}],["a dessert wine",[[["väkevät viinit","muut viinit","portviinit","valkoviinit","hedelmä- ja aromatisoidut viinit"],1]]],["yksi pullo konjakkia",[[["konjakit","vs-konjakit","vsop-konjakit","xo-konjakit","muut konjakit"],1]]],["a six-pack of lonkero",[[["long drink","maustettu long drink"],6]]]];
// BRANDS was written after outside reviewers (round 4) caught brand swaps ("Jägermeister" became another bitter); it holds their
// four cases plus twelve more brand requests, and four more after round 5. A request passes when the one line's product name carries
// the brand asked for, or, for things Alko does not sell as asked, when nothing is picked.
const BRANDS = [["a bottle of Jägermeister",/^jägermeister\b/i,1],["a bottle of Minttu",/^minttu peppermint/i,1],["Aperol for spritz",/^aperol/i,1],["six original long drinks",/^original long drink( tölkki)?$/i,6],["one Jägermeister 0.5 l",/^jägermeister$/i,1],["a bottle of Koskenkorva",/^koskenkorva/i,1],["two Lapin Kulta",/^lapin kulta/i,2],["a Baileys",/baileys/i,1],["Bombay Sapphire gin",/bombay/i,1],["Moët champagne",/^mo[eë]t/i,1],["Captain Morgan spiced rum",/captain morgan/i,1],["Absolut vodka",/^absolut/i,1],["a bottle of Hennessy",/hennessy/i,1],["a bottle of Jaloviina",/jaloviina/i,1],["Karhu beer, six cans",/^karhu/i,6],["Smirnoff",/smirnoff/i,1],
  // added after round-5 reviewers: an exact age statement, the flagship of a brand, and two things Alko does not sell as asked (left out, not swapped)
  ["Laphroaig 10",/^laphroaig 10/i,1],["a bottle of Baileys",/^baileys original/i,1],["two Fat Lizard beers",null,0],["a non alcoholic gin",null,0]];
const CASES = [["two ciders and a gin",[[["siiderit","alkoholittomat siiderit"],2],[["ginit"],1]]],["a six-pack of lager",[[["oluet"],6]]],["one bottle of champagne",[[["kuohuviinit"],1]]],["a bottle of red wine for a pasta dinner",[[["punaviinit"],1]]],["some non-alcoholic beer, around 10 euros",[[["alkoholittomat oluet"],null]],{"budget":10}],["kaksi lonkeroa ja pullo valkoviiniä",[[["long drink","maustettu long drink"],2],[["valkoviinit"],1]]],["pullo Jallua",[[["brandyt","hedelmätisleet","muut konjakit","konjakit","maustetut viinat"],1]]],["Kossu",[[["viina","maustetut viinat","vodka"],1]]],["a bottle of single malt whisky under 50 euros",[[["mallasviskit","blended-viskit","viskit","amerikkalaiset viskit","muut viskit"],1]]],["vodka and tonic water",[[["vodka","maustetut vodkat"],1],[["mikserit","vedet, mehut ja muut alkoholittomat"],1]]],["four IPAs",[[["oluet"],4]]],["prosecco for a party, three bottles",[[["kuohuviinit"],3]]],["a rosé wine and two apple ciders",[[["roseeviinit"],1],[["siiderit","alkoholittomat siiderit"],2]]],["dark rum",[[["Tumma rommi","vaalea rommi","rommit"],1]]],["a bottle of tequila",[[["Tequilat"],1]]],["a port wine",[[["portviinit","väkevät viinit"],1]]],["a cream liqueur",[[["liköörit"],1]]],["a pony and a lawnmower",[],{"left_out":2}],["crisps and two beers",[[["oluet"],2]],{"left_out":1}],["900 bottles of cognac",[[["konjakit","vs-konjakit","vsop-konjakit","xo-konjakit","muut konjakit"],12]],{"capped":1}],["kuusi olutta",[[["oluet"],6]]],["siideri",[[["siiderit","alkoholittomat siiderit"],1]]],["gin, tonic and lime",[[["ginit"],1],[["mikserit","vedet, mehut ja muut alkoholittomat"],1]],{"left_out":1}],["a nice white wine for fish",[[["valkoviinit"],1]]],["punaviiniä ja juustoa",[[["punaviinit"],1]],{"left_out":1}],["two long drinks",[[["long drink","maustettu long drink"],2]]],["an alcohol-free sparkling wine",[[["alkoholittomat kuohuviinit"],1]]],["twelve cans of lager",[[["oluet"],12]]],["a bottle of Koskenkorva and a bottle of Minttu",[[["viina","maustetut viinat","vodka"],1],[["liköörit"],1]]],["bourbon",[[["mallasviskit","blended-viskit","viskit","amerikkalaiset viskit","muut viskit"],1]]]];
const out = [];
const SETS = (process.env.SETS || 'tuned,heldout,brands,strangers').split(',');
const get = async (text) => { await new Promise((ok) => setTimeout(ok, 3000)); /* stay under the LLM relay's rate limit */ for (let i = 1; ; i++) { try { const x = await fetch(BASE + '/api/plan?text=' + encodeURIComponent(text), { signal: AbortSignal.timeout(90000) }); if (x.status < 500 || i === 3) return await x.json(); } catch (e) { if (i === 3) throw e; } await new Promise((ok) => setTimeout(ok, 5000 * i)); } }; // a dropped connection is asked again, at most 3 times
if (SETS.includes('brands')) for (const [text, re, qty] of BRANDS) {
  const r = await get(text), why = [];
  if (!re) { if (r.lines.length) why.push('picked ' + r.lines.map((l) => l.name).join(', ') + ' instead of leaving it out'); }
  else if (r.lines.length !== 1) why.push(r.lines.length + ' lines');
  else { if (!re.test(r.lines[0].name)) why.push('picked ' + r.lines[0].name); if (r.lines[0].qty !== qty) why.push('qty ' + r.lines[0].qty + ' not ' + qty); }
  out.push({ set: 'brands', text, pass: !why.length, why, source: r.source, basket: r.lines.map((l) => l.qty + ' x ' + l.name + ' [' + l.group + ', ' + l.minAge + '+]'), left_out: r.unmatched });
  console.log((why.length ? 'FAIL ' : 'ok   ') + 'b ' + text + (why.length ? '  <- ' + why.join('; ') : ''));
}
for (const [set, list] of [['tuned', CASES], ['heldout', HELDOUT]].filter(([s]) => SETS.includes(s))) for (const [text, expect, extra = {}] of list) {
  const r = await get(text);
  const used = new Set(), why = [];
  for (const [groups, qty] of expect) {
    const i = r.lines.findIndex((l, k) => !used.has(k) && groups.includes(l.group));
    if (i < 0) { why.push('no ' + groups[0]); continue; }
    used.add(i);
    if (qty != null && r.lines[i].qty !== qty) why.push(r.lines[i].group + ' qty ' + r.lines[i].qty + ' not ' + qty);
  }
  if (r.lines.length > expect.length) why.push('extra: ' + r.lines.filter((l, k) => !used.has(k)).map((l) => l.name).join(', '));
  if (extra.left_out && (r.unmatched || []).length < extra.left_out) why.push('left out ' + (r.unmatched || []).length + ' not ' + extra.left_out);
  if (extra.budget && r.budget !== extra.budget) why.push('budget ' + r.budget + ' not ' + extra.budget);
  if (extra.capped && !(r.capped || []).length) why.push('cap not noted');
  out.push({ set, text, pass: !why.length, why, source: r.source, basket: r.lines.map((l) => l.qty + ' x ' + l.name + ' [' + l.group + ']'), left_out: r.unmatched, budget: r.budget, capped: r.capped });
  console.log((why.length ? 'FAIL ' : 'ok   ') + set[0] + ' ' + text + (why.length ? '  <- ' + why.join('; ') : ''));
}
if (SETS.includes('strangers')) for (const [text, expect, extra = {}] of STRANGERS) {
  const r = await get(text);
  const why = grade(r, expect, extra);
  out.push({ set: 'strangers', text, pass: !why.length, why, source: r.source, basket: r.lines.map((l) => l.qty + ' x ' + l.name + ' [' + l.group + ', ' + l.volume + ' l, ' + l.price + ' EUR]'), left_out: r.unmatched, budget: r.budget, capped: r.capped });
  console.log((why.length ? 'FAIL ' : 'ok   ') + 's ' + text + (why.length ? '  <- ' + why.join('; ') : ''));
}
const count = (s) => ({ requests: out.filter((o) => o.set === s).length, pass: out.filter((o) => o.set === s && o.pass).length });
let commit = null; try { commit = (await import('node:child_process')).execSync('git rev-parse --short HEAD').toString().trim(); } catch {}
const res = { measured_at: new Date().toISOString(), base_url: BASE, commit, tuned: count('tuned'), heldout: count('heldout'), brands: count('brands'), strangers: count('strangers'), note: 'Requests and expected categories written by the builder; one run each against the live planner. "tuned": the 30 requests used while fixing the planner and search. "heldout": 20 written afterwards and never tuned on. "brands": 20 brand and exact-product requests written after outside reviewers found swaps (their cases included); a pass needs the named brand, or nothing picked when Alko does not sell it as asked. "strangers": every drinks request the outside reviewers typed in judging rounds 1 to 6, plus two misses reported in round 7 and one in round 8 (their words, the builder\'s expected baskets; see scripts/strangers.mjs), graded on product, quantity, size, origin, price cap, budget and what was left out.', results: out };
if (SETS.length === 4) fs.writeFileSync(new URL('../evidence/plan-eval.json', import.meta.url), JSON.stringify(res, null, 1));
console.log('tuned ' + res.tuned.pass + '/' + res.tuned.requests + ', held out ' + res.heldout.pass + '/' + res.heldout.requests + ', brands ' + res.brands.pass + '/' + res.brands.requests + ', strangers ' + res.strangers.pass + '/' + res.strangers.requests);
