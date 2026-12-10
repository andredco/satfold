import { Buffer } from 'buffer';
import { Transaction, address } from 'bitcoinjs-lib';
import {
  BITCOIN_GENESIS,
  getBitcoinBlock,
  getBitcoinTransaction,
  verifyConfirmationPath,
} from './bitcoin.mjs';
import { MAINNET_SUPPLY, INVENTORY_PROFILE } from './preset.mjs';
import { allocationBinding, allocationCommitment, verifyInventoryBinding } from './bitcoin-allocation.mjs';

const outpointPattern = /^[a-f0-9]{64}:0$/;
const mismatch = (message) => Object.assign(Error(message), { name: 'InventoryMismatch' });
export function inventoryPlan(mint, receiver) {
  const program = address.fromBech32(receiver);
  if (program.prefix !== 'bc') throw Error('Use Bitcoin mainnet for the inventory controller.');
  const ownerScript =
    (program.version === 0 ? '00' : program.version === 1 ? '51' : '') +
    Buffer.from([program.data.length]).toString('hex') +
    Buffer.from(program.data).toString('hex');
  if (!/^(?:0014[a-f0-9]{40}|5120[a-f0-9]{64})$/.test(ownerScript))
    throw Error('Use a Bitcoin mainnet P2WPKH or Taproot receiving address.');
  const record = allocationBinding({ bitcoinGenesis: BITCOIN_GENESIS, mint, ownerScript });
  const script = allocationCommitment(record);
  return { mint, address: receiver, ownerScript, postageSats: '1000', commitment: script.slice(4), record };
}
export async function assertInventoryUnspent(outpoint, { signal, fetchImpl = fetch } = {}) {
  if (!outpointPattern.test(outpoint)) throw mismatch('Invalid Bitcoin inventory outpoint.');
  const txid = outpoint.slice(0, 64);
  const results = await Promise.all(
    ['https://mempool.space/api', 'https://blockstream.info/api'].map(async (base) => {
      const timeout = AbortSignal.timeout(10000);
      const r = await fetchImpl(base + '/tx/' + txid + '/outspend/0', {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        cache: 'no-store',
      });
      if (!r.ok) throw Error('Bitcoin inventory spend status unavailable.');
      const body = await r.json();
      if (typeof body.spent !== 'boolean') throw Error('Incomplete BTC spend status.');
      return body.spent;
    }),
  );
  if (results.some(Boolean)) throw Error('The initial Bitcoin inventory has already been spent.');
}
export async function readLaunchInventory(
  manifest,
  {
    signal,
    requireUnspent = false,
    transactionReader = getBitcoinTransaction,
    blockReader = getBitcoinBlock,
    ancestryReader = verifyConfirmationPath,
    fetchImpl,
  } = {},
) {
  if (!outpointPattern.test(manifest.bitcoinInventory))
    throw mismatch('Use the inventory transaction ID followed by :0.');
  const result = await transactionReader(manifest.bitcoinInventory.slice(0, 64), {
    signal,
    includeRaw: true,
    verifyWitness: true,
  });
  if (
    !result.merkleVerified ||
    !result.crossChecked ||
    !result.proofOfWorkVerified ||
    !(result.confirmations >= 6)
  )
    throw Error('The inventory anchor needs six confirmations and corroborated Bitcoin block inclusion.');
  const tx = Transaction.fromHex(result.rawHex);
  if (tx.hasWitnesses() && !result.witnessVerified)
    throw Error('Bitcoin inventory witness inclusion has not been established.');
  let verified;
  try {
    verified = verifyInventoryBinding({
      manifest: {
        ...MAINNET_SUPPLY,
        protocol: INVENTORY_PROFILE,
        ...manifest,
        bitcoinGenesis: BITCOIN_GENESIS,
      },
      rawTransaction: result.rawHex,
    });
  } catch (error) {
    throw mismatch(error.message);
  }
  const checkpointHeight = result.blockHeight + 5;
  const block = await blockReader(checkpointHeight, { signal });
  if (!block.crossChecked || !block.proofOfWorkVerified || block.height !== checkpointHeight)
    throw Error('Bitcoin inventory checkpoint is awaiting corroboration.');
  if (manifest.bitcoinInventoryCheckpoint != null && manifest.bitcoinInventoryCheckpoint !== block.blockHash)
    throw mismatch('Inventory checkpoint differs from the active Bitcoin chain.');
  await ancestryReader(result, block, { signal, fetchImpl });
  if (requireUnspent) await assertInventoryUnspent(manifest.bitcoinInventory, { signal, fetchImpl });
  return {
    ...verified,
    blockHeight: result.blockHeight,
    blockHash: result.blockHash,
    confirmations: result.confirmations,
    checkpointHeight,
    checkpointHash: block.blockHash,
  };
}
