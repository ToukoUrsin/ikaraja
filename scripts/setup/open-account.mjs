
// Create a Concordium TESTNET identity (test IP, fictional attributes) and an account, then ask the faucet for CCD.
import { createIdentityRequest, createCredentialPayload, signCredentialTransaction, getAccountAddress, TransactionExpiry, ConcordiumHdWallet, serializeCredentialDeploymentPayload } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';
import { mnemonicToSeedSync } from '@scure/bip39';
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
const mn = process.env.MN; const IDX = Number(process.env.IDX || 0); const OUT = process.env.OUT;
const attrs = JSON.parse(process.env.ATTRS);
const seed = Buffer.from(mnemonicToSeedSync(mn)).toString('hex');
const client = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());
const global = await client.getCryptographicParameters();
const ips = await (await fetch('https://wallet-proxy.testnet.concordium.com/v2/ip_info')).json();
const ip = ips.find(x => x.ipInfo.ipIdentity === 0);
const arThreshold = Math.min(Object.keys(ip.arsInfos).length - 1, 255);
let idObject;
const cache = OUT + '/identity-' + IDX + '.json';
if (fs.existsSync(cache)) idObject = JSON.parse(fs.readFileSync(cache, 'utf8'));
else {
  const req = createIdentityRequest({ globalContext: global, ipInfo: ip.ipInfo, arsInfos: ip.arsInfos, seed, net: 'Testnet', identityIndex: IDX, arThreshold });
  const params = new URLSearchParams({ scope: 'identity', response_type: 'code', redirect_uri: 'ConcordiumRedirectToken', state: JSON.stringify({ idObjectRequest: req }) });
  const r1 = await fetch(ip.metadata.issuanceStart + '?' + params, { redirect: 'manual' });
  const verifier = r1.headers.get('location');
  const html = await (await fetch(verifier)).text();
  const hidden = Object.fromEntries([...html.matchAll(/<input[^>]*type="hidden"[^>]*name="([^"]+)"[^>]*value="([^"]*)"/g)].map(m => [m[1], m[2]]));
  const form = new URLSearchParams({ ...hidden, ...attrs });
  const submitUrl = new URL('/api/submit', verifier).toString();
  const r2 = await fetch(submitUrl, { method: 'POST', body: form, redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  let loc = r2.headers.get('location');
  console.log('submit', r2.status, loc && loc.slice(0, 200));
  if (!loc) { console.log((await r2.text()).slice(0, 2000)); process.exit(1); }
  // follow redirects until we see ConcordiumRedirectToken
  let hops = 0;
  while (!loc.includes('ConcordiumRedirectToken') && hops++ < 5) {
    const r = await fetch(new URL(loc, submitUrl), { redirect: 'manual' });
    const nl = r.headers.get('location'); console.log('hop', r.status, nl && nl.slice(0, 200));
    if (!nl) { console.log((await r.text()).slice(0, 1500)); process.exit(1); }
    loc = nl;
  }
  const codeUri = decodeURIComponent(loc.split('code_uri=')[1]);
  for (let i = 0; i < 60; i++) {
    const j = await (await fetch(codeUri)).json();
    if (j.status === 'done') { idObject = j.token.identityObject.value; break; }
    if (j.status === 'error') { console.log('error', JSON.stringify(j)); process.exit(1); }
    await new Promise(r => setTimeout(r, 2000));
  }
  fs.writeFileSync(cache, JSON.stringify(idObject));
  console.log('identity ok');
}
const credNumber = Number(process.env.CRED || 0);
const expiry = TransactionExpiry.futureMinutes(10);
const payload = createCredentialPayload({ ipInfo: ip.ipInfo, globalContext: global, arsInfos: ip.arsInfos, idObject, revealedAttributes: [], seedAsHex: seed, net: 'Testnet', identityIndex: IDX, credNumber }, expiry);
const wallet = ConcordiumHdWallet.fromHex(seed, 'Testnet');
const signingKey = wallet.getAccountSigningKey(0, IDX, credNumber).toString('hex');
const sig = await signCredentialTransaction(payload, signingKey);
const address = getAccountAddress(payload.unsignedCdi.credId);
console.log('address', address.address);
try {
  const ser = serializeCredentialDeploymentPayload([sig], payload);
  const h = await client.sendCredentialDeploymentTransaction(ser, expiry);
  console.log('cred tx', h.toString ? Buffer.from(h.buffer||h).toString('hex') : h);
  const st = await client.waitForTransactionFinalization(h);
  console.log('finalized', JSON.stringify(st.summary?.type || st, (k,v)=>typeof v==='bigint'?v.toString():v).slice(0,300));
} catch (e) { console.log('deploy err', e.message); }
const drop = await fetch('https://wallet-proxy.testnet.concordium.com/v0/testnetGTUDrop/' + address.address, { method: 'PUT' });
console.log('faucet', drop.status, (await drop.text()).slice(0, 300));
fs.writeFileSync(OUT + '/account-' + IDX + '-' + credNumber + '.json', JSON.stringify({ address: address.address, identityIndex: IDX, credNumber, ipIdentity: 0 }));
