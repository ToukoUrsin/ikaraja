// The open shopping agent (registry token 1657, Ethereum identity bound via CIS-8) run from another machine against the
// deployed store. Nothing here touches the store's code: the agent finds the store through its public A2A card, checks the
// badge, talks A2A over the internet and pays over x402. The consenting human is a testnet persona whose key and identity
// this script holds (it signs the consent and makes the ZK proof, as their wallet would).
// usage: CCD_TESTNET_OWNER_MNEMONIC=... node scripts/outside-agent.mjs [persona] ["request"]   (BASE env)
import fs from 'node:fs';
import { runShopper } from '../server/shopper.mjs';
import { byId, signConsent, prove } from '../server/wallet.mjs';
const BASE = process.env.BASE || 'https://hk-concordium-trusted-age.fly.dev';
const who = byId[process.argv[2] || 'mikko'];
const text = process.argv[3] || 'two ciders and a gin';
const events = [];
const t0 = new Date().toISOString();
let pending = null;
const emit = (e) => { events.push(e); console.log(e.kind, e.reason || e.vra_tx || e.receipt?.payment_tx || ''); if (e.kind === 'proof_needed') pending = e; };
const waitHuman = async (kind) => {
  const last = events[events.length - 1];
  if (kind === 'consent') return { approve: true, signature: await signConsent(who, last.message) };
  if (kind === 'proof') return { presentation: await prove(who, pending.request) };
};
await runShopper({ text, persona: null, account: who.account, mode: 'ikaraja', storeCardUrl: BASE + '/agents/store.json', baseUrl: BASE, emit, waitHuman });
const out = { what: 'Open shopping agent run outside the store\'s server, against the deployed store over its public A2A endpoint', started_at: t0, host: process.env.HOST_LABEL || 'a machine outside the store server', store: BASE + '/agents/store.json', human: who.account, text, events };
fs.writeFileSync(new URL('../evidence/outside-run.json', import.meta.url), JSON.stringify(out, null, 2) + '\n');
process.exit(0);
