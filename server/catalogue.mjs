// Real catalogue: Alko's public product list (11,650 products), fetched from alko.fi's public product search on 2026-12-02.
import fs from 'node:fs';
const raw = JSON.parse(fs.readFileSync(new URL('../data/catalogue.json', import.meta.url), 'utf8'));
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
export const SOURCE = { name: 'Alko product list (alko.fi public product search)', fetched_at: raw.fetched_at, url: 'https://www.alko.fi/fi/tuotteet' };

// Finnish Alcohol Act 1102/2017 (Finlex, consolidated text read 2026-12-02): s.3 an alcoholic beverage is a drink with more than
// 1.2% ABV, a strong one more than 22%; s.37 no retail sale under 18, and no strong drink under 20 (from 3.1.2027 also in delivery).
export function minAgeFor(abv) {
  const a = Number(abv) || 0;
  if (a > 22) return 20;
  if (a > 1.2) return 18;
  return 0;
}

export const products = raw.rows.map(([id, name, abv, price, volume, main, group, country, producer, online, image]) => ({
  id: String(id), name, abv: Number(abv) || 0, price: Number(price) || 0, volume: Number(volume) || 0,
  main, group, country, producer, online: !!online, image,
  minAge: minAgeFor(abv), text: norm([name, group, main, producer, country].join(' ')),
  nameWords: norm(name).split(/[^a-z0-9]+/).filter(Boolean), textWords: norm([group, main, producer, country].join(' ')).split(/[^a-z0-9]+/).filter(Boolean),
}));
export const byId = new Map(products.map((p) => [p.id, p]));
export const groups = [...new Set(products.map((p) => p.group).filter(Boolean))];

// Brand words lead product names ("Jägermeister", "Minttu", "Koskenkorva"); descriptors do not ("dark", "dry", "red").
// A word is a brand word when it is not a category word and at least 30% of the names that hold it start with it.
const PACK = new Set(['tolkki', 'muovipullo', 'pullo', 'pack', 'pkt', 'lasipullo', 'hanapakkaus', 'pussi', 'box', 'x']);
// pack sizes and strengths are not part of a product's name, age statements are: "Laphroaig 10 Year Old" and "15 Year Old" are two products
const baseName = (p) => p.nameWords.filter((w, i) => !PACK.has(w) && !/^\d+(pack|pk)$/.test(w) && !(/^\d+$/.test(w) && !/^(year|years|yo|anos|ans|y)$/.test(p.nameWords[i + 1] || '')));
const inName = {}, leads = {}, family = {};
const catWords = new Set();
for (const p of products) {
  for (const w of new Set(p.nameWords)) inName[w] = (inName[w] || 0) + 1;
  leads[p.nameWords[0]] = (leads[p.nameWords[0]] || 0) + 1;
  const b = baseName(p).join(' '); family[b] = (family[b] || 0) + 1;
  for (const w of norm(p.group + ' ' + p.main).split(/[^a-z0-9]+/)) if (w) catWords.add(w);
}
const isCategory = (t) => [...catWords].some((c) => c.startsWith(t) || (c.length >= 5 && t.startsWith(c)));
export const brandTerms = (s) => [...new Set(words(s))].filter((t) => t.length >= 4 && (leads[t] || 0) / (inName[t] || 1) >= 0.3 && !isCategory(t));
// A rare name word (in at most 3 product names, e.g. "lizard" of Fat Lizard) means a specific product was asked for, so the
// planner's group alone must not stand in for it.
export const rareTerms = (s) => [...new Set(words(s))].filter((t) => t.length >= 4 && inName[t] >= 1 && inName[t] <= 3 && !isCategory(t));
// does this product carry the brand the person named?
export const hasBrand = (p, brands) => !brands.length || brands.some((b) => p.nameWords.includes(b));

const VARIANTS = ['pink', 'white', 'rose'];
const NON_DRINK = new Set(['lahjapakkaaminen', 'ostospakkaaminen', 'juomatarvikkeet']);
// also: the item as the user named it (e.g. "Minttu peppermint"). Its words break ties toward the product they asked for,
// so "minttu" picks Minttu Peppermint, not the cheapest Minttu flavour.
export function search(query, { group, limit = 8, maxPrice, also, single = false, cheap = false, dear = false, unit = false, vol, small, bottle, country, box } = {}) {
  let x = { vol, small, bottle, country, box };
  let strict = rank(query, group, maxPrice, false, also, single, x);
  // an origin nobody stocks in this group ("a Finnish sake") falls back to any origin
  if (country && !strict.length) { x = { ...x, country: null }; strict = rank(query, group, maxPrice, false, also, single, x); }
  // A group can hold only miniatures (Alko's "viskit"); then look in sibling groups too ("mallasviskit", "blended-viskit").
  let best = group && (!strict.length || strict[0][0] < 1) ? rank(query, group, maxPrice, true, also, single, x) : strict;
  // cheap: the person gave a budget, so take the cheapest of the near-best matches
  if (cheap && best.length) { const top = best[0][0]; best = best.filter((x) => x[0] >= top - 1).sort((a, b) => a[1].price - b[1].price); }
  // dear: "the most expensive whisky" — the priciest of the near-best matches (normal sizes keep their lead through the score)
  if (dear && best.length) { const top = best[0][0]; best = best.filter((x) => x[0] >= top - 0.5).sort((a, b) => b[1].price - a[1].price); }
  // unit: "the cheapest vodka" — the lowest price per litre of the near-best matches
  if (unit && best.some((x) => x[1].volume <= 1.5)) best = best.filter((x) => x[1].volume <= 1.5); // a bottle, not a 3 l box
  if (unit && best.length) { const top = best[0][0]; best = best.filter((x) => x[0] >= top - 1).sort((a, b) => a[1].price / (a[1].volume || 1) - b[1].price / (b[1].volume || 1)); }
  return best.slice(0, limit).map((x) => x[1]);
}

// Words that name a container or a mood, not a product: "a bottle of champagne" must not match "Late Bottled Vintage".
const STOP = new Set(['bottle', 'bottles', 'can', 'cans', 'pullo', 'pulloa', 'pulloja', 'tolkki', 'tolkkia', 'box', 'some', 'the', 'of', 'and', 'for', 'with', 'nice', 'good', 'cheap', 'big', 'small', 'large', 'one', 'two', 'three', 'four', 'six', 'an', 'my', 'me', 'please', 'drink', 'drinks', 'juoma', 'most', 'expensive', 'priciest', 'cheapest', 'best', 'finest', 'premium', 'favourite', 'favorite', 'kallein', 'kalleinta', 'halvin', 'halvinta', 'paras', 'parasta']);
// Finnish or English words that do not appear in Alko product names, mapped to words that do.
const SYN = { samppanja: 'champagne', samppanjaa: 'champagne', shampanja: 'champagne', kuohuviini: 'brut', sparkling: 'brut', whiskey: 'whiskey', viski: 'whisky', konjakki: 'konjak', konjakkia: 'konjak', cognac: 'konjak', cognacs: 'konjak', rommi: 'rum', olut: 'olut', bubbly: 'brut' };
// English fruit words also search their Finnish form: "apple cider" is often "omenasiideri" in Alko's list.
const ALSO = { apple: 'omena', pear: 'paaryna', cherry: 'kirsikka', strawberry: 'mansikka', raspberry: 'vadelma', blueberry: 'mustikka', lingonberry: 'puolukka', rhubarb: 'raparperi', elderflower: 'seljankukka', cranberry: 'karpalo' };
// A region Alko names never spell out: an Islay malt is one from an Islay distillery.
const REGION = { islay: ['laphroaig', 'lagavulin', 'ardbeg', 'bowmore', 'caol', 'bruichladdich', 'bunnahabhain', 'kilchoman', 'octomore'] };
const words = (s) => norm(s).split(/[^a-z0-9]+/).filter((t) => t.length > 1 && !STOP.has(t) && !/^\d+$/.test(t)).flatMap((t) => (REGION[t] || (ALSO[t] ? [t, ALSO[t]] : [SYN[t] || t])));
// Kind words that most names leave out ("Ballantine's Finest" is a whisky without saying so): inside the planner's group they match every product.
const KIND = { whisky: 'visk', whiskey: 'visk', viski: 'visk', konjak: 'konjak', cider: 'siider', ciders: 'siider', siideri: 'siider', siideria: 'siider', siidereita: 'siider' };

function rank(query, group, maxPrice, broad, also, single, x = {}) {
  const terms = [...new Set(words(query))];
  const extra = words(also).filter((t) => t.length > 2 && !terms.includes(t));
  // age statements and series numbers next to a brand ("Laphroaig 10", "Koskenkorva 38"); bare quantities are not product numbers
  const nums = brandTerms(query + ' ' + (also || '')).length ? [...new Set(norm(query + ' ' + (also || '')).match(/\b(1[0-9]|[2-5][0-9])\b/g) || [])] : [];
  const g = group ? norm(group) : null;
  const asked = new Set([...terms, ...words(also)]);
  const stem = g ? g.replace(/t$/, '') : null;
  const scored = [];
  for (const p of products) {
    if (p.price <= 0) continue;
    if (g && norm(p.group) !== g && !(broad && norm(p.group).includes(stem))) continue;
    if (maxPrice && p.price > maxPrice) continue;
    if (x.country && p.country !== x.country) continue;
    let s = 0;
    // whole words beat prefixes beat the inside of a Finnish compound ("omenasiideri"); short terms never match inside a word,
    // so "gin" finds gins, not "Original Long Drink"
    for (const t of terms) {
      if (g && KIND[t] && norm(p.group).includes(KIND[t])) { s += 4; continue; }
      if (p.nameWords.includes(t)) s += 4;
      // a short term is a whole word or its plural: "gin" is not "ginger", "ipa" is not "ipanema"
      else if (t.length <= 3 ? p.nameWords.includes(t + 's') : p.nameWords.some((w) => w.startsWith(t))) s += 3;
      else if (t.length >= 5 && p.nameWords.some((w) => w.includes(t))) s += 2;
      else if (p.textWords.some((w) => w.startsWith(t) || (t.length >= 5 && w.includes(t)))) s += 1;
      if (s && p.textWords.some((w) => w.startsWith(t)) && p.nameWords.some((w) => w.startsWith(t))) s += 1; // "gin" in the name and in the group "ginit"
    }
    if (terms.length && s === 0) continue;
    for (const t of extra) if (p.nameWords.some((w) => w.startsWith(t))) s += 1.5;
    if (p.online) s += 0.5;
    // "six lagers" means six cans, not six multipacks
    if (single && /\d+\s*-?\s*(pack|pkt|x\s*\d)/i.test(p.name)) s -= 3;
    // prefer normal sizes over miniatures: a can or bottle for beer and cider, 0.5 l or more for wine and spirits
    if (p.volume > 0 && p.volume < 0.3) s -= 2;
    if (p.abv > 8 && p.volume > 0 && p.volume < 0.5) s -= 2;
    if (p.volume > 5) s -= 4; // kegs (20 l) are not "two beers"
    // the size the person asked for: "Finlandia 0.7 l", "half a litre", "a small bottle"; "a bottle" is not a can, carton or bag
    if (x.vol && Math.abs(p.volume - x.vol) < 0.011) s += 3;
    if (x.small && p.volume >= 0.15 && p.volume <= 0.5) s += 2.5;
    if (p.volume > 1.5 && p.volume <= 5 && !x.box) s -= 1.5; // a 3 l bag-in-box only when asked
    if (single && p.nameWords.includes('saatavuus')) s -= 3; // "(saatavuus 1 plo)": Alko has one bottle, not twelve
    if (x.bottle && p.nameWords.some((w) => /tolkki|kartonki|pussi|hanapakkaus/.test(w))) s -= 1.5;
    // a variant nobody asked for: "port wine" is not Porto Cruz Pink, "a gin" is not a pink gin
    for (const v of VARIANTS) if (p.nameWords.includes(v) && !asked.has(v)) s -= 0.5;
    // "a dry riesling" is not an off-dry or medium one
    if ((asked.has('dry') || asked.has('kuiva')) && !asked.has('off') && p.nameWords.some((w) => ['off', 'medium', 'halbtrocken', 'feinherb', 'semi', 'puolikuiva', 'lieblich'].includes(w))) s -= 2;
    for (const n of nums) if (p.nameWords.includes(n)) s += 2; // "Laphroaig 10" is the 10 Year Old
    if (!g && NON_DRINK.has(p.group)) continue;
    scored.push([s, p]);
  }
  // A named brand ("a bottle of Minttu") means the brand's own product: a name that starts with the brand, then the one Alko
  // stocks in the most sizes (the flagship: Baileys Original, Minttu Peppermint), then the closest name, then price. Generic requests ("a gin") stay cheapest-first.
  const said = new Set([...terms, ...extra]);
  // (a region such as Islay expands to many distilleries: that is a generic ask, cheapest first)
  const region = norm(query + ' ' + (also || '')).split(/[^a-z0-9]+/).some((t) => REGION[t]);
  if (!region && (terms.some((t) => brandTerms(t).length) || extra.some((t) => brandTerms(t).length))) {
    const left = (p) => baseName(p).filter((w) => !said.has(w) && ![...said].some((t) => w.startsWith(t))).length;
    const lead = (p) => (said.has(p.nameWords[0]) ? 0 : 1); // "Minttu" means Minttu's own bottle, not "Koskenkorva Minttu"
    scored.sort((a, b) => b[0] - a[0] || lead(a[1]) - lead(b[1]) || family[baseName(b[1]).join(' ')] - family[baseName(a[1]).join(' ')] || left(a[1]) - left(b[1]) || a[1].price - b[1].price);
  } else scored.sort((a, b) => b[0] - a[0] || a[1].price - b[1].price);
  return scored;
}

export function stats() {
  const total = products.length;
  const n20 = products.filter((p) => p.minAge === 20).length;
  const n18 = products.filter((p) => p.minAge === 18).length;
  const n0 = products.filter((p) => p.minAge === 0).length;
  return { total, age20: n20, age18: n18, age0: n0 };
}

export const publicProduct = (p) => p && ({ id: p.id, name: p.name, abv: p.abv, price: p.price, volume: p.volume, group: p.group, country: p.country, minAge: p.minAge, image: p.image, url: 'https://www.alko.fi/fi/tuotteet/' + p.id });
