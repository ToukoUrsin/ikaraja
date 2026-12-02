// One-off: give the open shopping agent an Ethereum identity. Bind an Ethereum key to the agent owner's Concordium account
// in the CIS-8 External Key Registry (the key signs the canonical bytes, the contract checks the signature on chain), then
// point the CIS-8004 agent's external_reference at that binding. Anyone holding the Ethereum address can then find the agent:
// owner_of_key -> Concordium account, agent_by_external_reference -> agent token.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { secp256k1 } from '@noble/curves/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import { mcpCall, updateContract, waitFinal, signerFor } from '../server/chain.mjs';
const SLUG = process.env.SLUG || 'shopper-open';
const NS = 'eip155:1', KT = 'secp256k1-uncompressed', SCHEME = 'ethereum-personal-sign';
const agents = JSON.parse(fs.readFileSync('data/agents.json', 'utf8'));
const a = agents[SLUG];
const KEYF = 'private/evm-' + SLUG + '.json';
if (!fs.existsSync(KEYF)) fs.writeFileSync(KEYF, JSON.stringify({ priv: crypto.randomBytes(32).toString('hex') }));
const priv = Buffer.from(JSON.parse(fs.readFileSync(KEYF, 'utf8')).priv, 'hex');
const pub = Buffer.from(secp256k1.getPublicKey(priv, false));
const address = '0x' + Buffer.from(keccak_256(pub.subarray(1))).subarray(-20).toString('hex');
const key = { namespace: NS, key_type: KT, public_key_hex: pub.toString('hex') };
console.log(SLUG, 'owner', a.owner, 'ethereum address', address);

let reg = await mcpCall('owner_of_key', { external_key: key });
if (!reg || !reg.concordium_account && !reg.account) {
  const cb = await mcpCall('build_cis8_canonical_bytes', { concordium_account: a.owner, external_namespace: NS, external_key_namespace: NS, external_key_type: KT, external_public_key_hex: key.public_key_hex, proof_scheme: SCHEME });
  if (process.env.SHOW) { console.log(JSON.stringify(cb).slice(0, 800)); process.exit(0); }
  const msg = Buffer.from(cb.canonical_bytes_hex || cb.bytes_hex || cb.canonical_hex, 'hex');
  const digest = keccak_256(Buffer.concat([Buffer.from('\x19Ethereum Signed Message:\n' + msg.length), msg]));
  const sig = secp256k1.sign(digest, priv);
  const signature_hex = Buffer.concat([Buffer.from(sig.toCompactRawBytes()), Buffer.from([27 + sig.recovery])]).toString('hex');
  const b = await mcpCall('build_cis8_register', { external_key: key, proof: { scheme: SCHEME, signature_hex }, metadata: [{ key: 'agentWallet', value: a.owner }], sender: a.owner });
  const h = await updateContract(a.owner, signerFor(a.idx, 0), { index: b.contract_address.index, receiveName: b.receive_name, parameterHex: b.parameter_hex, energy: b.suggested_energy || 60000 });
  console.log('cis8 register tx', h); await waitFinal(h);
  a.evm = { address, namespace: NS, public_key_hex: key.public_key_hex, cis8_tx: h, cis8_contract: b.contract_address };
  fs.writeFileSync('data/agents.json', JSON.stringify(agents, null, 2));
  reg = await mcpCall('owner_of_key', { external_key: key });
}
console.log('owner_of_key', JSON.stringify(reg).slice(0, 400));
const c8 = a.evm?.cis8_contract || { index: 12801, subindex: 0 };
const ref = { contract_address: { index: c8.index, subindex: c8.subindex }, kind: 'Cis8', key };
let found = await mcpCall('agent_by_external_reference', { external_reference: ref });
if (!found || String(found.token_id) !== String(a.token_id)) {
  const b = await mcpCall('build_set_external_reference', { token_id: a.token_id, external_reference: ref, sender: a.owner });
  const h = await updateContract(a.owner, signerFor(a.idx, 0), { index: b.contract_address.index, receiveName: b.receive_name, parameterHex: b.parameter_hex, energy: b.suggested_energy || 30000 });
  console.log('set external reference tx', h); await waitFinal(h);
  a.evm = { ...(a.evm || {}), address, namespace: NS, public_key_hex: key.public_key_hex, extref_tx: h };
  fs.writeFileSync('data/agents.json', JSON.stringify(agents, null, 2));
  found = await mcpCall('agent_by_external_reference', { external_reference: ref });
}
console.log('agent_by_external_reference', JSON.stringify(found).slice(0, 500));
process.exit(0);
