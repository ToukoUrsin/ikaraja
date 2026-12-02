// Cost of one age-checked sale on Concordium: energy of the three real testnet transactions of a sale, priced with the
// current testnet and mainnet chain parameters. usage: node scripts/cost.mjs <payment_tx> <vra_tx> <record_tx>
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';
import { TransactionHash } from '@concordium/web-sdk';
const [pay, vra, rec] = process.argv.slice(2);
const node = (host) => new ConcordiumGRPCNodeClient(host, 20000, credentials.createSsl(), { timeout: 15000 });
const test = node('grpc.testnet.concordium.com'), main = node('grpc.mainnet.concordium.software');
const out = { measured_at: new Date().toISOString(), txs: {} };
for (const [k, h] of Object.entries({ payment: pay, age_request: vra, audit_record: rec })) {
  const s = await test.getBlockItemStatus(TransactionHash.fromHexString(h));
  const sum = s.outcome?.summary;
  out.txs[k] = { tx: h, energy: Number(sum.energyCost.value ?? sum.energyCost), type: sum.type + (sum.transactionType ? ':' + sum.transactionType : '') };
}
const energy = Object.values(out.txs).reduce((a, t) => a + t.energy, 0);
for (const [name, c] of [['testnet', test], ['mainnet', main]]) {
  const p = await c.getBlockChainParameters();
  const r = (x) => Number(x.numerator) / Number(x.denominator);
  const eurPerNrg = r(p.euroPerEnergy), microPerEur = r(p.microGTUPerEuro);
  out[name] = { euro_per_energy: eurPerNrg, microccd_per_euro: microPerEur, sale_energy: energy, sale_cost_eur: +(energy * eurPerNrg).toFixed(6), sale_cost_ccd: +(energy * eurPerNrg * microPerEur / 1e6).toFixed(6) };
}
console.log(JSON.stringify(out, null, 2));
process.exit(0);
