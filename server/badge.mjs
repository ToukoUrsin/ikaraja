// Check a counterparty agent before dealing with it: fetch its A2A card, read the Concordium badge, ask the Agent Registry
// (MCP check_badge) for the on-chain record, and require: active agent, on-chain agent_uri == the URL we fetched,
// on-chain metadata_hash == SHA-256 of the bytes we fetched. A copied badge on another URL fails.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { mcpCall, fetchRetry } from './chain.mjs';

// A card this server itself serves is read from its own copy (the same bytes /agents/ sends), so a busy server never times
// out fetching itself; any other card comes over HTTPS.
const SELF = (process.env.BASE_URL || 'https://hk-concordium-trusted-age.fly.dev') + '/agents/';
export async function cardBytes(url) {
  const name = url.startsWith(SELF) ? url.slice(SELF.length) : null;
  if (name && /^[a-z0-9-]+\.json$/.test(name)) return fs.readFileSync(new URL('../public/agents/' + name, import.meta.url));
  const r = await fetchRetry(url, { headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return Buffer.from(await r.arrayBuffer());
}
import { secp256k1 } from '@noble/curves/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
const ethAddress = (hex) => { const p = secp256k1.ProjectivePoint.fromHex(hex).toRawBytes(false); return '0x' + Buffer.from(keccak_256(p.subarray(1))).subarray(-20).toString('hex'); };
export const BADGE_URI = 'https://docs.concordium.com/a2a-extensions/concordium-badge/v1';
const tail = (s) => String(s || '').split(':').pop();

export async function verifyAgentCard(cardUrl) {
  const checks = [];
  const add = (name, ok, detail) => { checks.push({ name, ok: !!ok, detail }); return !!ok; };
  let bytes, card;
  try {
    bytes = await cardBytes(cardUrl);
    card = JSON.parse(bytes.toString('utf8'));
  } catch (e) {
    add('Agent card fetched', false, String(e.message || e));
    return { ok: false, checks };
  }
  add('Agent card fetched', true, cardUrl);
  const ext = (card.capabilities?.extensions || []).find((e) => e.uri === BADGE_URI);
  if (!add('Card carries a Concordium badge', !!ext, ext ? ext.params?.tokenAddress : 'no badge extension')) return { ok: false, checks, card: { name: card.name } };
  const badge = String(ext.params.tokenAddress).split('cis-2:')[1];
  let chk;
  // The registry fetches the card itself; when this one-CPU server is busy making a proof, that fetch can time out. Ask again.
  try {
    for (let i = 1; ; i++) {
      chk = await mcpCall('check_badge', { id: badge });
      if (chk.badge_valid === true || i >= 3 || !(chk.issues || []).some((x) => /could not fetch card/i.test(x.message || ''))) break;
      await new Promise((ok) => setTimeout(ok, 1500 * i));
    }
  }
  catch (e) { add('Agent Registry MCP server: tools/call check_badge', false, String(e.message || e)); return { ok: false, checks, badge }; }
  add('Agent Registry MCP server: tools/call check_badge', true, 'agent-registry-mcp.concordium.com/mcp answered for token ' + chk.token_id);
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  const oc = chk.on_chain || {};
  add('Registered and active on CIS-8004 (testnet 12802,0)', chk.checks?.on_chain_agent_found && oc.status === 'Active', 'token ' + chk.token_id + ', status ' + oc.status);
  add('Badge valid per Agent Registry', chk.badge_valid === true, (chk.issues || []).map((i) => i.message).join('; ') || 'no issues');
  add('On-chain agent URI is this card', oc.agent_uri === cardUrl, 'on chain: ' + oc.agent_uri);
  add('Card SHA-256 matches on-chain hash', oc.metadata_hash_hex === sha, sha.slice(0, 16) + '… vs ' + String(oc.metadata_hash_hex || '').slice(0, 16) + '…');
  // An agent that also lives on another chain carries a CIS-8 external reference: check the key is still bound to its owner.
  let evm = null;
  try {
    const ao = await mcpCall('agent_of', { token_id: chk.token_id });
    const er = ao?.external_reference;
    if (er?.kind === 'Cis8' && er.key?.public_key_hex) {
      const b = await mcpCall('owner_of_key', { external_key: er.key });
      evm = { address: ethAddress(er.key.public_key_hex), namespace: er.key.namespace };
      add('Ethereum identity bound to the owner (CIS-8 External Key Registry)', b?.owner === oc.owner_account && b?.status === 'Active', evm.address + ' (' + evm.namespace + ') -> ' + String(b?.owner || 'no binding').slice(0, 10) + '…, owner_of_key');
    }
  } catch (e) { add('External reference lookup (agent_of, owner_of_key)', false, String(e.message || e)); }
  const ok = checks.every((c) => c.ok);
  // A card can declare that its agent acts for whoever signs consent to an order (skill tag per-order-consent); the tag is
  // part of the card bytes, so it is pinned on chain with the hash like everything else.
  const delegated = (card.skills || []).some((s) => (s.tags || []).includes('per-order-consent'));
  return { ok, checks, badge, token_id: chk.token_id, owner: oc.owner_account, wallet: tail(ext.params.agentWallet) || oc.owner_account, delegated, evm, endpoint: card.url, card: { name: card.name, url: cardUrl } };
}
