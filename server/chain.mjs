// Concordium testnet helpers: keys from one HD mnemonic (env CCD_TESTNET_OWNER_MNEMONIC), gRPC client, per-account send queue.
import * as SDK from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';
import { mnemonicToSeedSync } from '@scure/bip39';
import { Buffer } from 'node:buffer';

const { ConcordiumHdWallet, AccountAddress, buildBasicAccountSigner, AccountTransactionType, CcdAmount, ContractAddress, ReceiveName, Parameter, Energy, TransactionExpiry, signTransaction, DataBlob } = SDK;
export { SDK };
export const NETWORK = 'Testnet';
export const EXPLORER = 'https://ccdexplorer.io/testnet';
// The public testnet node sometimes answers HTTP 502 (gRPC UNAVAILABLE). Retry every promise-returning client call a few
// times. Patched on the prototype so the x402 client and facilitator, which build their own clients, get it too.
const TRANSIENT = (e) => /UNAVAILABLE|HTTP status code 50[234]/.test(String(e?.code) + ' ' + String(e?.message));
// A read that ran out of time is asked again too; a send is not, so a transaction is never sent twice.
const SLOW = (e) => /DEADLINE_EXCEEDED|Deadline exceeded/i.test(String(e?.code) + ' ' + String(e?.message));
for (let proto = ConcordiumGRPCNodeClient.prototype; proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
  for (const k of Object.getOwnPropertyNames(proto)) {
    const d = Object.getOwnPropertyDescriptor(proto, k);
    if (k === 'constructor' || typeof d.value !== 'function' || d.value.__retry) continue;
    const fn = d.value;
    const wrapped = function (...args) {
      const first = fn.apply(this, args);
      if (!first || typeof first.then !== 'function') return first;
      return (async () => {
        let err;
        for (let i = 0; i < 5; i++) {
          try { return await (i === 0 ? first : fn.apply(this, args)); }
          catch (e) { err = e; if (!TRANSIENT(e) && !(SLOW(e) && !/^send/.test(k) && i < 2)) throw e; await new Promise((r) => setTimeout(r, 300 * (i + 1))); }
        }
        throw err;
      })();
    };
    wrapped.__retry = true;
    Object.defineProperty(proto, k, { ...d, value: wrapped });
  }
}
export const grpc = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl(), { timeout: 20000 });

let wallet = null;
export function hd() {
  if (!wallet) {
    const mn = process.env.CCD_TESTNET_OWNER_MNEMONIC;
    if (!mn) throw new Error('CCD_TESTNET_OWNER_MNEMONIC not set');
    wallet = ConcordiumHdWallet.fromHex(Buffer.from(mnemonicToSeedSync(mn.trim())).toString('hex'), NETWORK);
  }
  return wallet;
}
// identityIndex/credNumber -> signer
export function signerFor(identityIndex, credNumber = 0) {
  return buildBasicAccountSigner(hd().getAccountSigningKey(0, identityIndex, credNumber).toString('hex'));
}
export function privKeyHex(identityIndex, credNumber = 0) {
  return hd().getAccountSigningKey(0, identityIndex, credNumber).toString('hex');
}

// Serialise all sends from one account so nonces never collide.
const queues = new Map();
export function withAccount(address, fn) {
  const prev = queues.get(address) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  queues.set(address, next.catch(() => {}));
  return next;
}

async function sendTx(address, signer, type, payload) {
  return withAccount(address, async () => {
    const sender = AccountAddress.fromBase58(address);
    const nonce = (await grpc.getNextAccountNonce(sender)).nonce;
    const header = { expiry: TransactionExpiry.futureMinutes(5), nonce, sender };
    const tx = { header, payload, type };
    const sig = await signTransaction(tx, signer);
    const hash = await grpc.sendAccountTransaction(tx, sig);
    return txHex(hash);
  });
}

export async function updateContract(address, signer, { index, subindex = 0, receiveName, parameterHex, energy = 30000, amount = 0n }) {
  return sendTx(address, signer, AccountTransactionType.Update, {
    amount: CcdAmount.fromMicroCcd(amount),
    address: ContractAddress.create(index, subindex),
    receiveName: ReceiveName.fromString(receiveName),
    message: Parameter.fromHexString(parameterHex),
    maxContractExecutionEnergy: Energy.create(energy),
  });
}

export async function registerData(address, signer, bytes) {
  return sendTx(address, signer, AccountTransactionType.RegisterData, { data: new DataBlob(Buffer.from(bytes)) });
}

// Polls the block item status instead of the SDK's stream wait: testnet nodes sometimes answer 502, and a
// failed stream inside the SDK surfaced as an unhandled rejection that took the process down.
export async function waitFinal(hashOrRef, timeoutMs = 90000, { committedOk = false } = {}) {
  const h = typeof hashOrRef === 'string' ? SDK.TransactionHash.fromHexString(hashOrRef) : hashOrRef;
  const end = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < end) {
    try {
      const s = await grpc.getBlockItemStatus(h);
      if (s.status === 'finalized' || (committedOk && s.status === 'committed')) return s.outcome ?? s.outcomes;
    } catch (e) { lastErr = e; }
    await new Promise((r) => setTimeout(r, 700));
  }
  throw new Error('transaction not finalized in time' + (lastErr ? ': ' + lastErr.message : ''));
}

export const txHex = (h) => (h == null ? null : typeof h === 'string' ? h : SDK.TransactionHash.toHexString(h));
export const json = (v) => JSON.stringify(v, (k, x) => typeof x === 'bigint' ? x.toString() : (x instanceof Uint8Array ? Buffer.from(x).toString('hex') : x));

// Agent Registry MCP (JSON-RPC over streamable HTTP). The server holds no keys; builders return payloads we sign.
export const MCP_URL = 'https://agent-registry-mcp.concordium.com/mcp';
// Card and registry fetches retry a dropped connection or a 5xx twice: one flaky request should not refuse a valid agent.
export async function fetchRetry(url, opts = {}, tries = 3, timeoutMs = 10000) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(timeoutMs) });
      if (r.status >= 500 && i < tries) throw new Error('HTTP ' + r.status);
      return r;
    } catch (e) {
      if (i >= tries) throw e;
      await new Promise((ok) => setTimeout(ok, 400 * i));
    }
  }
}

async function mcpOnce(name, args, timeoutMs) {
  const r = await fetchRetry(MCP_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name, arguments: { network: 'testnet', ...args } } }),
  }, 3, timeoutMs);
  const t = await r.text();
  const m = t.match(/^data: (.*)$/m);
  return JSON.parse(m ? m[1] : t);
}

export async function mcpCall(name, args, timeoutMs = 15000) {
  let j;
  try { j = await mcpOnce(name, args, timeoutMs); } catch { j = await mcpOnce(name, args, timeoutMs); } // one more try on an unreadable answer
  if (j.error) throw new Error('MCP ' + name + ': ' + JSON.stringify(j.error));
  const txt = j.result?.content?.[0]?.text ?? '';
  if (j.result?.isError) throw new Error('MCP ' + name + ': ' + txt.slice(0, 500));
  try { return JSON.parse(txt); } catch { return txt; }
}
