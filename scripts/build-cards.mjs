// Build A2A Agent Cards with the Concordium badge via the Agent Registry MCP, write the exact bytes we serve, pin their SHA-256 on chain.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { mcpCall, updateContract, waitFinal, signerFor } from '../server/chain.mjs';
const BASE = process.env.BASE_URL;
const agents = JSON.parse(fs.readFileSync('data/agents.json', 'utf8'));
const persona = { 'shopper-aino': 'Aino', 'shopper-mikko': 'Mikko', 'shopper-leo': 'Leo' };
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
const provider = { organization: 'Ikäraja testnet demo', url: BASE };
const desc = {
  store: 'Store agent of Kellari, a testnet demo shop. Sells from a catalogue of 11,650 real products (Alko public product list, prices in EUR). For every basket it asks a zero-knowledge age proof scaled to the items: 18+ for drinks up to 22% ABV, 20+ above that (Finnish Alcohol Act). Takes payment by x402 on Concordium testnet with sponsored fees and anchors a verification audit record on chain. Testnet demo: nothing is shipped.',
};
const skills = {
  store: [
    { id: 'search_catalogue', name: 'Search the catalogue', description: 'A2A message/send with one data part {skill, input}. Input {query, max_price_eur?, limit?}. Returns products with id, name, ABV, price and the legal minimum age.', tags: ['commerce', 'catalogue'] },
    { id: 'quote_basket', name: 'Quote a basket', description: 'Input {items:[{id, qty}]}. Prices the basket and states the legal minimum age of each item (18+, or 20+ over 22% ABV).', tags: ['commerce', 'age-restricted'] },
    { id: 'open_order', name: 'Open an order', description: 'Input {order, buyer_card_url, consent:{account, signature}}. Checks the buyer agent badge and the human consent signed over the exact order, anchors a Concordium Verify and Access request bound to the order hash, returns verification_request and pay_url.', tags: ['concordium-id', 'agent-registry', 'consent'] },
    { id: 'age_proof_presentation', name: 'Present the age proof', description: 'Input {order_id, presentation}. Verifies the zero-knowledge presentation against the anchored request and the consenting account. A refusal is anchored on chain.', tags: ['concordium-id', 'zkp'] },
    { id: 'checkout_x402', name: 'Checkout over x402', description: 'Input {order_id}. Returns pay_url; GET it for HTTP 402 with Concordium exact-scheme requirements, then pay with PAYMENT-SIGNATURE. Fees are sponsored; the store anchors a verification audit record.', tags: ['x402', 'payments'] },
  ],
  shopper: [
    { id: 'shop', name: 'Shop for my human', description: 'Turns a request into a basket, checks the store agent badge, gets consent, proves age, pays.', tags: ['shopping', 'x402'] },
  ],
  open: [
    { id: 'shop_for_wallet_holder', name: 'Shop for whoever consents', description: 'Acts for any person who signs consent to one exact order with their own Concordium wallet. That person proves age from their own wallet; the agent pays from its own wallet.', tags: ['shopping', 'x402', 'per-order-consent'] },
  ],
};
const openDesc = 'Open shopping agent run by the operator of the Ikäraja testnet demo. It acts for any person who signs consent to one exact order with their own Concordium wallet; that person proves their age from their own wallet, and the agent pays from its own wallet. Before it pays any store it checks the store agent badge on the Concordium Agent Registry.';
for (const [slug, a] of Object.entries(agents)) {
  if (ONLY && !ONLY.includes(slug)) continue;
  if (a.metadata_hash && !process.env.FORCE) { console.log('skip', slug); continue; }
  const isStore = slug === 'store', isOpen = slug === 'shopper-open';
  const card = await mcpCall('build_agent_card', {
    name: a.name,
    description: isStore ? desc.store : isOpen ? openDesc : 'Shopping agent acting for ' + persona[slug] + ', a testnet persona identified by the Concordium testnet identity provider. Before it pays any store it checks the store agent badge on the Concordium Agent Registry, asks ' + persona[slug] + ' to consent to the exact basket, proves age with a zero-knowledge proof and pays over x402.',
    agent_uri: a.agent_uri, owner_account: a.owner, token_id: a.token_id,
    skills: isStore ? skills.store : isOpen ? skills.open : skills.shopper, provider, documentation_url: BASE + '/about',
    ...(a.evm ? { external_reference: { kind: 'Cis8', namespace: a.evm.namespace, identifier: a.evm.address } } : {}),
  });
  let json = card.agent_card_json;
  if (isStore) {
    // The store answers A2A JSON-RPC (message/send) at its own endpoint; the card URL stays the registered agent_uri.
    const c = JSON.parse(json);
    Object.assign(c, { url: BASE + '/a2a/store', preferredTransport: 'JSONRPC', protocolVersion: '0.3.0' });
    json = JSON.stringify(c, null, 2);
  } else if (JSON.parse(json).metadata_hash_hex) throw new Error('unexpected');
  const bytes = Buffer.from(json, 'utf8');
  const hash = crypto.createHash('sha256').update(bytes).digest('hex');
  if (!isStore && hash !== card.metadata_hash_hex) throw new Error('hash mismatch ' + slug);
  fs.writeFileSync('public/agents/' + slug + '.json', bytes);
  // The impostor is a byte-for-byte copy of the store card on another URL.
  if (isStore) fs.writeFileSync('public/agents/impostor-store.json', bytes);
  const b = await mcpCall('build_set_agent_uri', { token_id: a.token_id, metadata_hash_hex: hash, sender: a.owner });
  const h = await updateContract(a.owner, signerFor(a.idx, 0), { index: b.contract_address.index, receiveName: b.receive_name, parameterHex: b.parameter_hex, energy: b.suggested_energy || 30000 });
  await waitFinal(h);
  Object.assign(a, { token_address: card.token_address, metadata_hash: hash, set_uri_tx: h });
  fs.writeFileSync('data/agents.json', JSON.stringify(agents, null, 2));
  console.log(slug, card.token_address, hash, h);
}
process.exit(0);
