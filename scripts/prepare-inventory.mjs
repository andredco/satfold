// Create and inspect an unsigned Bitcoin Core PSBT. This command has no signing or broadcasting path.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parseArgs } from 'node:util';
import { address, Psbt, Transaction } from 'bitcoinjs-lib';
import { pathToFileURL } from 'node:url';
import { inventoryPlan } from '../mainnet/launch-inventory.mjs';
import { MAINNET_SUPPLY, INVENTORY_PROFILE } from '../mainnet/preset.mjs';
import { BITCOIN_GENESIS } from '../mainnet/bitcoin.mjs';
import { verifyInventoryBinding } from '../mainnet/bitcoin-allocation.mjs';

const exec = promisify(execFile);
export async function createInventoryPsbt({ mint, controller, wallet, feeRate }, rpc) {
  if (!wallet || !/^\d+(?:\.\d{1,3})?$/.test(feeRate) || Number(feeRate) <= 0)
    throw Error('Provide a Bitcoin Core wallet and positive fee rate in sat/vB.');
  const plan = inventoryPlan(mint, controller);
  if ((await rpc('getblockchaininfo')).chain !== 'main')
    throw Error('Bitcoin Core must be on Bitcoin mainnet.');
  const { version } = await rpc('getnetworkinfo');
  if (!Number.isSafeInteger(version)) throw Error('Bitcoin Core did not report its wallet RPC version.');
  // Core 32 changed the default to BIP 370. Request the BIP 174 format that
  // the byte-level verifier below and existing external wallets support.
  const psbtVersion = version >= 320000 ? ['true', '2', '0'] : [];
  const result = await rpc(
    'walletcreatefundedpsbt',
    '[]',
    JSON.stringify([{ [controller]: '0.00001000' }, { data: plan.commitment }]),
    '0',
    JSON.stringify({ add_inputs: true, changePosition: 2, fee_rate: feeRate, minconf: 1 }),
    ...psbtVersion,
  );
  const psbt = Psbt.fromBase64(result.psbt);
  const raw = Transaction.fromBuffer(psbt.data.globalMap.unsignedTx.toBuffer());
  const manifest = {
    ...MAINNET_SUPPLY,
    protocol: INVENTORY_PROFILE,
    bitcoinGenesis: BITCOIN_GENESIS,
    mint,
    bitcoinInventory: raw.getId() + ':0',
  };
  const inventory = verifyInventoryBinding({ manifest, rawTransaction: raw.toHex() });
  if (
    inventory.ownerScript !== plan.ownerScript ||
    ![-1, 2].includes(result.changepos) ||
    raw.outs.length !== (result.changepos === 2 ? 3 : 2)
  )
    throw Error('Unexpected PSBT output or change destination.');
  if (result.changepos === 2) {
    const changeAddress = address.fromOutputScript(raw.outs[2].script);
    const change = await rpc('getaddressinfo', changeAddress);
    if (!change.ischange || !(change.ismine || change.iswatchonly))
      throw Error('The funding wallet could not verify its own change output.');
  }
  let inputSats = 0n;
  for (const [i, input] of psbt.data.inputs.entries()) {
    const ref = raw.ins[i];
    const previous = input.nonWitnessUtxo && Transaction.fromBuffer(input.nonWitnessUtxo);
    if (previous && !Buffer.from(previous.getHash()).equals(ref.hash))
      throw Error('PSBT contains an unrelated funding transaction.');
    const source = previous?.outs[ref.index] ?? input.witnessUtxo;
    if (!source || (input.witnessUtxo && source.value !== input.witnessUtxo.value))
      throw Error('Cannot verify the PSBT funding amount.');
    inputSats += source.value;
  }
  const feeSats = inputSats - raw.outs.reduce((sum, out) => sum + out.value, 0n);
  const declared = Math.round(Number(result.fee) * 100_000_000);
  if (feeSats < 0n || !Number.isSafeInteger(declared) || feeSats !== BigInt(declared))
    throw Error('Bitcoin Core and the PSBT disagree on the mining fee.');
  return {
    format: 'satfold/unsigned-inventory-psbt/1',
    mint,
    controller,
    postageSats: '1000',
    feeSats: String(feeSats),
    feeBtc: result.fee,
    changePosition: result.changepos,
    psbt: result.psbt,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({
      options: {
        mint: { type: 'string' },
        controller: { type: 'string' },
        wallet: { type: 'string' },
        'fee-rate': { type: 'string' },
      },
    });
    const args = { ...values, feeRate: values['fee-rate'] };
    const rpc = async (method, ...params) =>
      JSON.parse(
        (
          await exec('bitcoin-cli', ['-chain=main', '-rpcwallet=' + args.wallet, method, ...params], {
            maxBuffer: 3000000,
          })
        ).stdout,
      );
    console.log(JSON.stringify(await createInventoryPsbt(args, rpc), null, 2));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
