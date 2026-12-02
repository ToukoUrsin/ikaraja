// Build A2A Agent Cards with the Concordium badge via the Agent Registry MCP, write the exact bytes we serve, pin their SHA-256 on chain.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { mcpCall, updateContract, waitFinal, signerFor } from '../server/chain.mjs';
const BASE = process.env.BASE_URL;
const agents = JSON.parse(fs.readFileSync('data/agents.json', 'utf8'));
const persona = { 'shopper-aino': 'Aino', 'shopper-mikko': 'Mikko', 'shopper-leo': 'Leo' };
const provider = { organization: 'Ikäraja testnet demo', url: BASE };
const desc = {
  store: 'Store agent of Kellari, a testnet demo shop. Sells from a catalogue of 11,650 real products (Alko public product list, prices in EUR). For every basket it asks a zero-knowledge age proof scaled to the items: 18+ for drinks up to 22% ABV, 20+ above that (Finnish Alcohol Act). Takes payment by x402 on Concordium testnet with sponsored fees and anchors a verification audit record on chain. Testnet demo: nothing is shipped.',
};
const skills = {
  store: [
    { id: 'quote_basket', name: 'Quote a basket', description: 'Prices a basket and states the legal minimum age for each item.', tags: ['commerce', 'age-restricted'] },
    { id: 'age_proof_request', name: 'Request an age proof', description: 'Anchors a Concordium Verify and Access request (VRA) bound to the order hash and verifies the zero-knowledge presentation.', tags: ['concordium-id', 'zkp'] },
    { id: 'checkout_x402', name: 'Checkout over x402', description: 'Returns HTTP 402 with Concordium exact-scheme requirements; settles a sponsored transfer.', tags: ['x402', 'payments'] },
  ],
  shopper: [
    { id: 'shop', name: 'Shop for my human', description: 'Turns a request into a basket, checks the store agent badge, gets consent, proves age, pays.', tags: ['shopping', 'x402'] },
  ],
};
for (const [slug, a] of Object.entries(agents)) {
  if (a.metadata_hash && !process.env.FORCE) { console.log('skip', slug); continue; }
  const isStore = slug === 'store';
  const card = await mcpCall('build_agent_card', {
    name: a.name,
    description: isStore ? desc.store : 'Shopping agent acting for ' + persona[slug] + ', a testnet persona identified by the Concordium testnet identity provider. Before it pays any store it checks the store agent badge on the Concordium Agent Registry, asks ' + persona[slug] + ' to consent to the exact basket, proves age with a zero-knowledge proof and pays over x402.',
    agent_uri: a.agent_uri, owner_account: a.owner, token_id: a.token_id,
    skills: isStore ? skills.store : skills.shopper, provider, documentation_url: BASE + '/about',
  });
  const bytes = Buffer.from(card.agent_card_json, 'utf8');
  const hash = crypto.createHash('sha256').update(bytes).digest('hex');
  if (hash !== card.metadata_hash_hex) throw new Error('hash mismatch ' + slug);
  fs.writeFileSync('public/agents/' + slug + '.json', bytes);
  const b = await mcpCall('build_set_agent_uri', { token_id: a.token_id, metadata_hash_hex: hash, sender: a.owner });
  const h = await updateContract(a.owner, signerFor(a.idx, 0), { index: b.contract_address.index, receiveName: b.receive_name, parameterHex: b.parameter_hex, energy: b.suggested_energy || 30000 });
  await waitFinal(h);
  Object.assign(a, { token_address: card.token_address, metadata_hash: hash, set_uri_tx: h });
  fs.writeFileSync('data/agents.json', JSON.stringify(agents, null, 2));
  console.log(slug, card.token_address, hash, h);
}
process.exit(0);
