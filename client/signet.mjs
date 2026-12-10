import { Buffer } from 'buffer';
import * as ecc from '@bitcoinerlab/secp256k1';
import { Transaction, address, initEccLib, networks, opcodes as op, payments, script } from 'bitcoinjs-lib';
import { tapleafHash } from 'bitcoinjs-lib/src/payments/bip341';
import { validateShape, transferBytes } from '../protocol/index.mjs';
import { verifyMlDsa44 } from './crypto-browser.mjs';

initEccLib(ecc);
export const SIGNET_GENESIS = '00000008819873e925422c1ff0f99f7cc9bbb232af63a077a480a3633bee1ef6';
const DEVNET = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const API = 'https://mempool.space/signet/api';
const MIN_POSTAGE = 546;
const MAX_FEE = 20000;
const hash = /^[0-9a-f]{64}$/;
const check = (test, message) => {
  if (!test) throw Error(message);
};

function recipientScript(destination) {
  // Signet uses the testnet address encoding. Require a native SegWit destination.
  check(
    typeof destination === 'string' && destination.startsWith('tb1'),
    'Enter a Bitcoin Signet receive address beginning with tb1.',
  );
  const witness = address.fromBech32(destination);
  check(
    witness.prefix === 'tb' &&
      ((witness.version === 0 && [20, 32].includes(witness.data.length)) ||
        (witness.version === 1 && witness.data.length === 32)),
    'Unsupported Signet receive address.',
  );
  return address.toOutputScript(destination, networks.testnet);
}

function buildCommit(checkpoint) {
  const { genesis, destination, feeRate, secretHex } = checkpoint;
  check(
    checkpoint.version === 1 && checkpoint.network === 'signet',
    'Unsupported inscription backup or network.',
  );
  validateShape(genesis);
  // A claim binds its networks through the verified mint and burn. The caller checks both before funding.
  if (genesis.op !== 'claim') {
    check(
      genesis.bitcoinGenesis === SIGNET_GENESIS && genesis.solanaGenesis === DEVNET,
      'Expected a Signet / Solana devnet record.',
    );
  }
  if (genesis.op === 'transfer') {
    check(
      verifyMlDsa44(
        Buffer.from(genesis.owner, 'base64'),
        transferBytes(genesis),
        Buffer.from(genesis.signature, 'base64'),
      ),
      'Invalid post-quantum transfer signature.',
    );
  }
  check(
    Number.isInteger(feeRate) && feeRate >= 1 && feeRate <= 10,
    'Choose a fee rate between 1 and 10 test sats/vB.',
  );
  check(typeof secretHex === 'string' && hash.test(secretHex), 'Incomplete Signet recovery key.');
  const secret = Buffer.from(secretHex, 'hex');
  check(ecc.isPrivate(secret), 'Invalid Signet recovery key.');
  const destinationScript = recipientScript(destination);
  const publicKey = ecc.xOnlyPointFromScalar(secret);
  const content = Buffer.from(JSON.stringify(genesis), 'utf8');
  check(content.length <= 16384, 'Record exceeds the inscription size limit.');
  const chunks = [];
  for (let i = 0; i < content.length; i += 520) chunks.push(content.subarray(i, i + 520));
  // A literal one-byte data push for the tag preserves ordinary Ordinals envelope encoding.
  const leaf = Buffer.concat([
    script.compile([
      destinationScript,
      op.OP_DROP,
      Buffer.from([feeRate + 32]),
      op.OP_DROP,
      publicKey,
      op.OP_CHECKSIG,
      op.OP_0,
      op.OP_IF,
      Buffer.from('ord'),
    ]),
    Buffer.from([1, 1]),
    script.compile([Buffer.from('application/json'), op.OP_0, ...chunks, op.OP_ENDIF]),
  ]);
  const tree = { output: leaf, version: 0xc0 };
  const output = payments.p2tr({
    internalPubkey: publicKey,
    scriptTree: tree,
    redeem: { output: leaf, redeemVersion: 0xc0 },
    network: networks.testnet,
  });
  return {
    leaf,
    control: output.witness[1],
    scriptPubKey: output.output,
    commitAddress: output.address,
    destinationScript,
    secret,
  };
}

function transactionTemplate(commit, outpoint, amount) {
  const tx = new Transaction();
  tx.version = 2;
  tx.addInput(Buffer.from(outpoint.txid, 'hex').reverse(), outpoint.vout, 0xfffffffd);
  tx.addOutput(commit.destinationScript, BigInt(amount));
  tx.setWitness(0, [new Uint8Array(64), commit.leaf, commit.control]);
  return tx;
}

function estimate(commit, feeRate) {
  const template = transactionTemplate(commit, { txid: '00'.repeat(32), vout: 0 }, MIN_POSTAGE);
  const feeSats = template.virtualSize() * feeRate;
  check(feeSats <= MAX_FEE, 'The reveal fee exceeds 20,000 test sats.');
  return { feeSats, minimumFunding: MIN_POSTAGE + feeSats };
}

export function prepareSignet(genesis, destination, feeRate = 2) {
  let key;
  do {
    key = crypto.getRandomValues(new Uint8Array(32));
  } while (!ecc.isPrivate(key));
  const checkpoint = {
    version: 1,
    network: 'signet',
    genesis: structuredClone(genesis),
    destination,
    feeRate,
    secretHex: Buffer.from(key).toString('hex'),
  };
  const commit = buildCommit(checkpoint);
  return { ...checkpoint, commitAddress: commit.commitAddress, ...estimate(commit, feeRate) };
}

export function restoreSignet(checkpoint) {
  const commit = buildCommit(checkpoint);
  const quote = estimate(commit, checkpoint.feeRate);
  check(
    checkpoint.commitAddress === commit.commitAddress &&
      checkpoint.feeSats === quote.feeSats &&
      checkpoint.minimumFunding === quote.minimumFunding,
    'The recovery file differs from the original funding instructions.',
  );
  return checkpoint;
}

async function esplora(path, options = {}) {
  const response = await fetch(API + path, {
    ...options,
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw Error('Bitcoin Signet explorer returned HTTP ' + response.status + '.');
  return response;
}

async function requireSignet() {
  const genesis = (await (await esplora('/block-height/0')).text()).trim();
  check(genesis === SIGNET_GENESIS, 'Bitcoin explorer did not identify the expected Signet network.');
}

function validateOutpoint(utxo) {
  check(
    utxo &&
      hash.test(utxo.txid) &&
      Number.isSafeInteger(utxo.vout) &&
      utxo.vout >= 0 &&
      utxo.vout <= 0xffffffff,
    'Invalid Signet funding outpoint.',
  );
}

export async function getSignetFunding(checkpoint) {
  restoreSignet(checkpoint);
  await requireSignet();
  const utxos = await (await esplora('/address/' + checkpoint.commitAddress + '/utxo')).json();
  return utxos
    .filter(
      (utxo) =>
        utxo.status?.confirmed && Number.isSafeInteger(utxo.value) && utxo.value >= checkpoint.minimumFunding,
    )
    .sort((a, b) => a.value - b.value || a.txid.localeCompare(b.txid) || a.vout - b.vout);
}

// Pure signing step. The raw parent authenticates the exact input value and locking script.
export function signSignetReveal(checkpoint, utxo, fundingHex) {
  restoreSignet(checkpoint);
  validateOutpoint(utxo);
  const commit = buildCommit(checkpoint);
  const parent = Transaction.fromHex(fundingHex);
  check(parent.getId() === utxo.txid, 'Funding transaction ID differs from the selected outpoint.');
  const prevout = parent.outs[utxo.vout];
  check(
    prevout && Buffer.compare(prevout.script, commit.scriptPubKey) === 0,
    'Funding does not pay this inscription commitment.',
  );
  check(
    Number.isSafeInteger(utxo.value) &&
      BigInt(utxo.value) === prevout.value &&
      utxo.value >= checkpoint.minimumFunding,
    'Insufficient or inconsistent funding value.',
  );
  const returnedSats = utxo.value - checkpoint.feeSats;
  const tx = transactionTemplate(commit, utxo, returnedSats);
  const digest = tx.hashForWitnessV1(
    0,
    [prevout.script],
    [prevout.value],
    Transaction.SIGHASH_DEFAULT,
    tapleafHash({ output: commit.leaf, version: 0xc0 }),
  );
  const signature = ecc.signSchnorr(digest, commit.secret, crypto.getRandomValues(new Uint8Array(32)));
  tx.setWitness(0, [signature, commit.leaf, commit.control]);
  check(
    tx.virtualSize() * checkpoint.feeRate === checkpoint.feeSats,
    'Reveal weight differs from the displayed quote.',
  );
  const txid = tx.getId();
  return { txid, inscriptionId: txid + 'i0', feeSats: checkpoint.feeSats, returnedSats, rawHex: tx.toHex() };
}

export async function broadcastSignetReveal(checkpoint, utxo) {
  restoreSignet(checkpoint);
  validateOutpoint(utxo);
  await requireSignet();
  const [fundingHex, status, outspend] = await Promise.all([
    esplora('/tx/' + utxo.txid + '/hex').then((r) => r.text()),
    esplora('/tx/' + utxo.txid + '/status').then((r) => r.json()),
    esplora('/tx/' + utxo.txid + '/outspend/' + utxo.vout).then((r) => r.json()),
  ]);
  check(
    status.confirmed && hash.test(status.block_hash),
    'Wait for confirmation of the Signet funding transaction.',
  );
  const receipt = signSignetReveal(checkpoint, utxo, fundingHex.trim());
  if (outspend.spent) {
    check(
      outspend.txid === receipt.txid,
      'The selected funding output has already been spent by another transaction.',
    );
    return receipt;
  }
  const response = await esplora('/tx', {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: receipt.rawHex,
  });
  check(
    (await response.text()).trim() === receipt.txid,
    'Signet broadcast response differs from the locally signed transaction ID.',
  );
  return receipt;
}

export async function getSignetStatus(txid) {
  check(hash.test(txid), 'Invalid Signet transaction ID.');
  await requireSignet();
  const status = await (await esplora('/tx/' + txid + '/status')).json();
  if (!status.confirmed) return { confirmed: false, confirmations: 0, blockHash: null, blockHeight: null };
  check(
    hash.test(status.block_hash) && Number.isSafeInteger(status.block_height) && status.block_height >= 0,
    'Invalid confirmation evidence.',
  );
  const [tip, atHeight] = await Promise.all([
    esplora('/blocks/tip/height').then((r) => r.text()),
    esplora('/block-height/' + status.block_height).then((r) => r.text()),
  ]);
  const confirmations = Number(tip.trim()) - status.block_height + 1;
  check(
    Number.isSafeInteger(confirmations) && confirmations >= 1 && atHeight.trim() === status.block_hash,
    'Confirmation changed during the Signet check. Retry.',
  );
  return { confirmed: true, confirmations, blockHash: status.block_hash, blockHeight: status.block_height };
}
