// Shopping agent "planner": turns a free-text request into catalogue searches. LLM via the hackathon relay (OpenAI route).
// Falls back to cached plans, then to a keyword parser, so the demo works when the LLM budget is used up.
import fs from 'node:fs';
import { groups } from './catalogue.mjs';
const CACHE_FILE = new URL('../data/plan-cache.json', import.meta.url);
const cache = fs.existsSync(CACHE_FILE) ? JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')) : {};
const key = (t) => t.trim().toLowerCase().replace(/\s+/g, ' ');

const SYSTEM = 'You are a shopping agent for a Finnish drinks shop whose catalogue is in Finnish. Turn the request into at most 5 basket items. ' +
  'For each item give: "query" (1-3 search words likely to appear in Finnish product names or in the group, e.g. a brand, grape, style, or a Finnish word like "omena" or "siideri"), ' +
  'Use Finnish brand names where you know them (Jallu = Jaloviina, Kossu = Koskenkorva). "qty" counts single bottles or cans: "a six-pack of lager" is qty 6. ' +
  '"group" (exactly one value from this list, or null): ' + JSON.stringify(groups) + ', "qty" (integer 1-12), "max_price_eur" (number or null), and "label" (2-5 English words naming the item as the user said it). ' +
  'Answer with JSON only: {"items":[...],"note":"<one short sentence>"}.';

export async function plan(text) {
  const k = key(text);
  if (cache[k]) return { ...cache[k], source: 'cache' };
  const base = process.env.OPENAI_BASE_URL, apiKey = process.env.OPENAI_API_KEY;
  if (base && apiKey) {
    try {
      const r = await fetch(base + '/chat/completions', {
        method: 'POST', signal: AbortSignal.timeout(20000),
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + apiKey },
        body: JSON.stringify({ model: 'gpt-6-luna', response_format: { type: 'json_object' }, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: text.slice(0, 500) }] }),
      });
      if (r.ok) {
        const j = await r.json();
        const out = JSON.parse(j.choices[0].message.content);
        if (Array.isArray(out.items) && out.items.length) {
          out.items = out.items.slice(0, 5).map((i) => ({ query: String(i.query || '').slice(0, 60), group: groups.includes(i.group) ? i.group : null, qty: Math.max(1, Math.min(12, parseInt(i.qty) || 1)), max_price_eur: Number(i.max_price_eur) || null, label: String(i.label || i.query).slice(0, 60) }));
          cache[k] = out;
          try { fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 1)); } catch {}
          return { ...out, source: 'llm' };
        }
      }
    } catch (e) { /* fall through */ }
  }
  return { ...fallback(text), source: 'keywords' };
}

const WORDS = { gin: ['gin', 'ginit'], cider: ['siideri', 'siiderit'], beer: ['olut', 'oluet'], lager: ['lager', 'oluet'], ipa: ['ipa', 'oluet'], wine: ['', 'punaviinit'], red: ['', 'punaviinit'], white: ['', 'valkoviinit'], rose: ['', 'roseeviinit'], prosecco: ['prosecco', 'kuohuviinit'], champagne: ['champagne', 'kuohuviinit'], vodka: ['vodka', 'vodka'], whisky: ['', 'mallasviskit'], whiskey: ['', 'amerikkalaiset viskit'], rum: ['', 'Tumma rommi'], tequila: ['', 'Tequilat'], 'long drink': ['long drink', 'long drink'], lonkero: ['lonkero', 'long drink'], juice: ['', 'vedet, mehut ja muut alkoholittomat'], tonic: ['tonic', 'mikserit'], 'alcohol-free': ['', 'alkoholittomat oluet'] };
const NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, twelve: 12 };
function fallback(text) {
  const parts = text.toLowerCase().split(/,| and | ja |\+/).map((s) => s.trim()).filter(Boolean);
  const items = [];
  for (const p of parts) {
    const w = Object.keys(WORDS).find((k) => p.includes(k));
    if (!w) continue;
    const m = p.match(/(\d+)|\b(a|an|one|two|three|four|five|six|twelve)\b/);
    const qty = m ? (Number(m[1]) || NUM[m[2]] || 1) : 1;
    items.push({ query: WORDS[w][0], group: WORDS[w][1], qty: Math.min(12, qty), max_price_eur: null, label: w });
  }
  return { items: items.slice(0, 5), note: 'Parsed with keywords (LLM not used).' };
}
