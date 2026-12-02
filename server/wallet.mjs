// Simulated ID wallets for three testnet personas. Their identities were issued by the Concordium TESTNET identity provider
// (fictional attributes we chose) and their accounts were opened from those identities. In production this code is the
// user's Concordium ID app; here the server holds the persona keys so a judge can run the flow without installing anything.
import fs from 'node:fs';
import { SDK, grpc, hd, signerFor, withAccount, NETWORK } from './chain.mjs';
import { ExactConcordiumScheme as X402Client } from '@x402/concordium/exact/client';
const { VerificationRequestV1, VerifiablePresentationV1, AccountAddress, createAccountCommitmentInputWithHdWallet, CredentialRegistrationId, signMessage } = SDK;
const P = (f) => new URL('../private/' + f, import.meta.url);
const read = (f) => JSON.parse(fs.readFileSync(P(f), 'utf8'));

export const PERSONAS = [
  { id: 'aino', name: 'Aino', idx: 1, agent: 'shopper-aino', note: 'Turned 19 in March' },
  { id: 'mikko', name: 'Mikko', idx: 2, agent: 'shopper-mikko', note: '31 years old' },
  { id: 'leo', name: 'Leo', idx: 3, agent: 'shopper-leo', note: '17 years old' },
];
for (const p of PERSONAS) {
  p.account = read('account-' + p.idx + '-0.json').address;
  const id = read('identity-' + p.idx + '.json');
  p._attrs = id.attributeList;
  const dob = id.attributeList.chosenAttributes.dob;
  p.age = ageOn(dob, new Date());
}
export const byId = Object.fromEntries(PERSONAS.map((p) => [p.id, p]));
// The operator of the open shopping agent. That agent acts for anyone who signs consent from their own Concordium wallet;
// it pays from this account, its own test budget. Identity issued by the testnet identity provider (attributes we chose).
export const OPERATOR = { id: 'operator', name: 'Open agent operator', idx: 4, agent: 'shopper-open', account: read('account-4-0.json').address };

function ageOn(dob, d) {
  const y = +dob.slice(0, 4), m = +dob.slice(4, 6), dd = +dob.slice(6, 8);
  let a = d.getUTCFullYear() - y;
  if (d.getUTCMonth() + 1 < m || (d.getUTCMonth() + 1 === m && d.getUTCDate() < dd)) a--;
  return a;
}

// Local check inside the wallet: can this person truthfully prove "at least N years old"? Nothing leaves the wallet.
export function canProve(p, minAge) { return ageOn(p._attrs.chosenAttributes.dob, new Date()) >= minAge; }

export async function credId(p) {
  const info = await grpc.getAccountInfo(AccountAddress.fromBase58(p.account));
  return info.accountCredentials[0].value.contents.credId;
}

// Build a zero-knowledge presentation for an anchored Verify-and-Access request, bound to this person's account credential.
export async function prove(p, requestJSON) {
  const request = VerificationRequestV1.fromJSON(requestJSON);
  const stmts = VerifiablePresentationV1.noRevealRequestedStatements(request.subjectClaims[0].statements);
  const input = createAccountCommitmentInputWithHdWallet(stmts, 0, p._attrs, hd(), p.idx, 0);
  const claims = [VerifiablePresentationV1.createAccountClaims(NETWORK, CredentialRegistrationId.fromHexString(await credId(p)), 0, stmts)];
  const pres = await VerifiablePresentationV1.createFromAnchor(grpc, request, claims, [input], []);
  return pres.toJSON();
}

export async function signConsent(p, message) {
  const sig = await signMessage(AccountAddress.fromBase58(p.account), message, signerFor(p.idx, 0));
  return sig;
}

export async function payX402(p, requirements, x402Version = 2) {
  const client = new X402Client({ accountAddress: AccountAddress.fromBase58(p.account), signer: signerFor(p.idx, 0) });
  return client.createPaymentPayload(x402Version, requirements);
}
export const lockAccount = (p, fn) => withAccount(p.account, fn);
