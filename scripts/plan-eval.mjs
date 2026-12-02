// Planner check: does the shopping agent turn free text into the right basket? Requests and expected categories were
// written by the builder (not an outside set). Each request goes to the live app's /api/plan (planner + catalogue match,
// no chain, no money). A request passes when every expected item is matched in an allowed Alko group with the expected
// quantity, nothing extra is added, non-drinks are left out, and budgets and caps are noticed.
//   node scripts/plan-eval.mjs [base_url]   -> writes evidence/plan-eval.json
import fs from 'node:fs';
const BASE = process.argv[2] || 'https://hk-concordium-trusted-age.fly.dev';
const CASES = [["two ciders and a gin",[[["siiderit","alkoholittomat siiderit"],2],[["ginit"],1]]],["a six-pack of lager",[[["oluet"],6]]],["one bottle of champagne",[[["kuohuviinit"],1]]],["a bottle of red wine for a pasta dinner",[[["punaviinit"],1]]],["some non-alcoholic beer, around 10 euros",[[["alkoholittomat oluet"],null]],{"budget":10}],["kaksi lonkeroa ja pullo valkoviiniä",[[["long drink","maustettu long drink"],2],[["valkoviinit"],1]]],["pullo Jallua",[[["brandyt","hedelmätisleet","muut konjakit","konjakit"],1]]],["Kossu",[[["viina","maustetut viinat"],1]]],["a bottle of single malt whisky under 50 euros",[[["mallasviskit","blended-viskit","viskit","amerikkalaiset viskit","muut viskit"],1]]],["vodka and tonic water",[[["vodka","maustetut vodkat"],1],[["mikserit","vedet, mehut ja muut alkoholittomat"],1]]],["four IPAs",[[["oluet"],4]]],["prosecco for a party, three bottles",[[["kuohuviinit"],3]]],["a rosé wine and two apple ciders",[[["roseeviinit"],1],[["siiderit","alkoholittomat siiderit"],2]]],["dark rum",[[["Tumma rommi","vaalea rommi","rommit"],1]]],["a bottle of tequila",[[["Tequilat"],1]]],["a port wine",[[["portviinit","väkevät viinit"],1]]],["a cream liqueur",[[["liköörit"],1]]],["a pony and a lawnmower",[],{"left_out":2}],["crisps and two beers",[[["oluet"],2]],{"left_out":1}],["900 bottles of cognac",[[["konjakit","vs-konjakit","vsop-konjakit","xo-konjakit","muut konjakit"],12]],{"capped":1}],["kuusi olutta",[[["oluet"],6]]],["siideri",[[["siiderit","alkoholittomat siiderit"],1]]],["gin, tonic and lime",[[["ginit"],1],[["mikserit","vedet, mehut ja muut alkoholittomat"],1]],{"left_out":1}],["a nice white wine for fish",[[["valkoviinit"],1]]],["punaviiniä ja juustoa",[[["punaviinit"],1]],{"left_out":1}],["two long drinks",[[["long drink","maustettu long drink"],2]]],["an alcohol-free sparkling wine",[[["alkoholittomat kuohuviinit"],1]]],["twelve cans of lager",[[["oluet"],12]]],["a bottle of Koskenkorva and a bottle of Minttu",[[["viina","maustetut viinat"],1],[["liköörit"],1]]],["bourbon",[[["mallasviskit","blended-viskit","viskit","amerikkalaiset viskit","muut viskit"],1]]]];
const out = [];
for (const [text, expect, extra = {}] of CASES) {
  const r = await fetch(BASE + '/api/plan?text=' + encodeURIComponent(text)).then((x) => x.json());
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
  out.push({ text, pass: !why.length, why, source: r.source, basket: r.lines.map((l) => l.qty + ' x ' + l.name + ' [' + l.group + ']'), left_out: r.unmatched, budget: r.budget, capped: r.capped });
  console.log((why.length ? 'FAIL ' : 'ok   ') + text + (why.length ? '  <- ' + why.join('; ') : ''));
}
const pass = out.filter((o) => o.pass).length;
const res = { measured_at: new Date().toISOString(), base_url: BASE, requests: out.length, pass, note: 'Requests and expected categories written by the builder; one run each against the live planner.', results: out };
fs.writeFileSync(new URL('../evidence/plan-eval.json', import.meta.url), JSON.stringify(res, null, 1));
console.log(pass + '/' + out.length + ' requests planned correctly');
