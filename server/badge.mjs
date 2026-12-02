// Check a counterparty agent before dealing with it: fetch its A2A card, read the Concordium badge, ask the Agent Registry
// (MCP check_badge) for the on-chain record, and require: active agent, on-chain agent_uri == the URL we fetched,
// on-chain metadata_hash == SHA-256 of the bytes we fetched. A copied badge on another URL fails.
import crypto from 'node:crypto';
import { mcpCall } from './chain.mjs';
export const BADGE_URI = 'https://docs.concordium.com/a2a-extensions/concordium-badge/v1';
const tail = (s) => String(s || '').split(':').pop();

export async function verifyAgentCard(cardUrl) {
  const checks = [];
  const add = (name, ok, detail) => { checks.push({ name, ok: !!ok, detail }); return !!ok; };
  let bytes, card;
  try {
    const r = await fetch(cardUrl, { signal: AbortSignal.timeout(10000), headers: { accept: 'application/json' } });
    bytes = Buffer.from(await r.arrayBuffer());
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
  try { chk = await mcpCall('check_badge', { id: badge }); }
  catch (e) { add('Agent Registry MCP server: tools/call check_badge', false, String(e.message || e)); return { ok: false, checks, badge }; }
  add('Agent Registry MCP server: tools/call check_badge', true, 'agent-registry-mcp.concordium.com/mcp answered for token ' + chk.token_id);
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  const oc = chk.on_chain || {};
  add('Registered and active on CIS-8004 (testnet 12802,0)', chk.checks?.on_chain_agent_found && oc.status === 'Active', 'token ' + chk.token_id + ', status ' + oc.status);
  add('Badge valid per Agent Registry', chk.badge_valid === true, (chk.issues || []).map((i) => i.message).join('; ') || 'no issues');
  add('On-chain agent URI is this card', oc.agent_uri === cardUrl, 'on chain: ' + oc.agent_uri);
  add('Card SHA-256 matches on-chain hash', oc.metadata_hash_hex === sha, sha.slice(0, 16) + '… vs ' + String(oc.metadata_hash_hex || '').slice(0, 16) + '…');
  const ok = checks.every((c) => c.ok);
  // A card can declare that its agent acts for whoever signs consent to an order (skill tag per-order-consent); the tag is
  // part of the card bytes, so it is pinned on chain with the hash like everything else.
  const delegated = (card.skills || []).some((s) => (s.tags || []).includes('per-order-consent'));
  return { ok, checks, badge, token_id: chk.token_id, owner: oc.owner_account, wallet: tail(ext.params.agentWallet) || oc.owner_account, delegated, endpoint: card.url, card: { name: card.name, url: cardUrl } };
}
