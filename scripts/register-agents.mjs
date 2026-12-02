// One-off: register our agents in the Concordium Agent Registry (CIS-8004, testnet) using the MCP builders, sign with our keys.
import fs from 'node:fs';
import { mcpCall, updateContract, waitFinal, signerFor, json } from '../server/chain.mjs';
const BASE = process.env.BASE_URL;
const acct = (i, c = 0) => JSON.parse(fs.readFileSync('private/account-' + i + '-' + c + '.json', 'utf8')).address;
const specs = JSON.parse(process.env.SPECS);
const out = fs.existsSync('data/agents.json') ? JSON.parse(fs.readFileSync('data/agents.json', 'utf8')) : {};
for (const s of specs) {
  if (out[s.slug]?.token_id != null) { console.log('skip', s.slug); continue; }
  const owner = acct(s.idx, s.cred || 0);
  const before = await mcpCall('agents_by_owner', { owner_account: owner });
  const b = await mcpCall('build_register', { sender: owner, agent_uri: BASE + '/agents/' + s.slug + '.json' });
  const h = await updateContract(owner, signerFor(s.idx, s.cred || 0), { index: b.contract_address.index, receiveName: b.receive_name, parameterHex: b.parameter_hex, energy: b.suggested_energy });
  console.log(s.slug, 'register tx', h);
  const fin = await waitFinal(h);
  console.log('finalized', json(fin.summary).slice(0, 600));
  const after = await mcpCall('agents_by_owner', { owner_account: owner });
  const mine = (after.agents || []).find(a => a.agent_uri === BASE + '/agents/' + s.slug + '.json');
  out[s.slug] = { ...s, owner, register_tx: h, token_id: mine?.token_id ?? null, agent_uri: mine?.agent_uri };
  fs.writeFileSync('data/agents.json', JSON.stringify(out, null, 2));
}
process.exit(0);
