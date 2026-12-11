// Read-only budget for the first public fee tier and one native Bitcoin launch.
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { Transaction } from 'bitcoinjs-lib';

const { values } = parseArgs({
  options: { 'sol-payer': { type: 'string' }, 'fee-rate': { type: 'string' } },
});
const feesUrl = 'https://mempool.space/api/v1/fees/recommended';

async function bitcoinBudget() {
  let rate = values['fee-rate'];
  if (rate === undefined) {
    const response = await fetch(feesUrl, { signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw Error('Bitcoin fee service unavailable. Supply --fee-rate in sat/vB.');
    rate = String((await response.json()).hourFee);
  }
  if (!/^(?:0|[1-9]\d{0,3})(?:\.\d{1,3})?$/.test(rate) || Number(rate) <= 0 || Number(rate) > 5000)
    throw Error('Supply a positive Bitcoin fee rate in sat/vB, up to 5000 and three decimals.');
  const milliSatsPerVbyte = Math.round(Number(rate) * 1000);
  const fixture = JSON.parse(await readFile(new URL('../public/evidence/bitcoin-allocation-settlement.json', import.meta.url), 'utf8'));
  function budget(hex, postage) {
    const tx = Transaction.fromHex(hex);
    if (tx.ins.length !== 1 || (postage !== undefined && tx.outs[0].value !== BigInt(postage)))
      throw Error('Unexpected Bitcoin funding fixture.');
    const vbytes = tx.virtualSize();
    return { vbytes, minerFeeSats: Math.ceil(vbytes * milliSatsPerVbyte / 1000) };
  }
  const anchorPostage = 1000;
  const revealPostage = 10000;
  const inventory = budget(fixture.binding.rawTransaction, anchorPostage);
  const commit = budget(fixture.genesis.bitcoin.rawCommit);
  const reveal = budget(fixture.genesis.bitcoin.rawTransaction, revealPostage);
  const anchorWalletSats = anchorPostage + inventory.minerFeeSats;
  const ordWalletSats = revealPostage + commit.minerFeeSats + reveal.minerFeeSats;
  return {
    feeRateSatPerVbyte: Number(rate),
    rateSource: values['fee-rate'] === undefined ? feesUrl + ' (hourFee)' : 'user supplied',
    sizeSource: 'Signed, one-input regtest transactions in bitcoin-allocation-settlement.json',
    inventory, commit, reveal,
    inventoryPostageSats: anchorPostage, inscriptionPostageSats: revealPostage,
    anchorWalletSats, ordWalletSats, totalSats: anchorWalletSats + ordWalletSats,
  };
}

async function main() {
  const script = fileURLToPath(new URL('../mainnet/simulate-product.mjs', import.meta.url));
  const [simulation, bitcoin] = await Promise.all([
    promisify(execFile)(process.execPath, [script, ...(values['sol-payer'] ? [values['sol-payer']] : [])], { timeout: 120000 }),
    bitcoinBudget(),
  ]);
  const report = JSON.parse(simulation.stdout);
  console.log(JSON.stringify({
    checkedAt: new Date().toISOString(), broadcast: false,
    solana: { simulationSlot: report.slot, ...report.separateTransactionEstimateLamports, unit: 'lamports' },
    bitcoin,
    assumptions: 'One fee tier, zero creation surcharge, no first buy, one-input Bitcoin transactions. Network fees, metadata size, wallet inputs and available account rent can change actual requirements.',
  }, null, 2));
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
