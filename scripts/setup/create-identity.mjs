
import { createIdentityRequest } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient as NodeClient, credentials } from '@concordium/web-sdk/nodejs';
import { generateMnemonic, mnemonicToSeedSync } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
const mn = process.env.MN;
if (!mn) { process.stdout.write(generateMnemonic(wordlist, 256)); process.exit(0); }
const seed = Buffer.from(mnemonicToSeedSync(mn)).toString('hex');
const client = new NodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());
const global = await client.getCryptographicParameters();
const ips = await (await fetch('https://wallet-proxy.testnet.concordium.com/v2/ip_info')).json();
const ip = ips.find(x => x.ipInfo.ipIdentity === 0);
const req = createIdentityRequest({ globalContext: global, ipInfo: ip.ipInfo, arsInfos: ip.arsInfos, seed, net: 'Testnet', identityIndex: Number(process.env.IDX||0), arThreshold: Math.min(Object.keys(ip.arsInfos).length - 1, 255) });
const params = new URLSearchParams({ scope: 'identity', response_type: 'code', redirect_uri: 'ConcordiumRedirectToken', state: JSON.stringify({ idObjectRequest: req }) });
const url = ip.metadata.issuanceStart + '?' + params.toString();
let r = await fetch(url, { redirect: 'manual' });
console.log('status', r.status, 'location', r.headers.get('location'));
const body = await r.text(); console.log(body.slice(0, 3000));
fs.writeFileSync('/tmp/ccd-idreq-url.txt', url);
