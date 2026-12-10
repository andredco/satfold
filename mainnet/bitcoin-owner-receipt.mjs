// Detached owner observation of an already published Bitcoin commit and reveal. Never broadcasts.
import { Buffer } from 'buffer';
import { Transaction, initEccLib, payments } from 'bitcoinjs-lib';
import * as ecc from '@bitcoinerlab/secp256k1';
import { isMlDsa44Key, sha256Hex, signOwnerMessage, verifyMlDsa44 } from '../client/crypto-browser.mjs';
import { findBitcoinEnvelopes, getBitcoinTransaction } from './bitcoin.mjs';
import { decodeLaunchInscription } from './profile.mjs';

initEccLib(ecc);
const format = 'satfold/bitcoin-owner-receipt/1';
const limit = 4000000;
const receiptKeys = [
  'format',
  'inscriptionId',
  'commitHex',
  'revealHex',
  'commitSignature',
  'revealSignature',
];
function check(test, message) {
  if (!test) throw Error(message);
}
function parseWire(hex) {
  check(
    typeof hex === 'string' &&
      hex.length > 0 &&
      hex.length <= limit * 2 &&
      hex.length % 2 === 0 &&
      /^[0-9a-f]+$/.test(hex),
    'Expected canonical lowercase Bitcoin transaction hex.',
  );
  const tx = Transaction.fromHex(hex);
  check(tx.toHex() === hex && tx.weight() <= limit, 'Bitcoin transaction bytes or weight are invalid.');
  return tx;
}
function transactionSummary(tx) {
  const wire = tx.toBuffer();
  return {
    txid: tx.getId(),
    wtxid: Buffer.from(tx.getHash(true)).reverse().toString('hex'),
    wireDigest: sha256Hex(wire),
    wireBytes: wire.length,
  };
}
function checkedLaunch(inputs) {
  check(/^[a-f0-9]{64}i0$/.test(inputs?.inscriptionId), 'Use a genesis inscription ID at index zero.');
  const reveal = parseWire(inputs.revealHex);
  check(
    inputs.inscriptionId === reveal.getId() + 'i0',
    'The selected inscription ID differs from the reveal.',
  );
  const envelopes = findBitcoinEnvelopes(reveal);
  check(
    envelopes.length === 1 &&
      envelopes[0].canonicalEnvelope &&
      envelopes[0].contentType === 'application/json' &&
      envelopes[0].body,
    'Expected one canonical Ordinals genesis envelope.',
  );
  const launch = decodeLaunchInscription(envelopes[0].body);
  check(launch.attestation, 'An owner-signed Satfold genesis is required.');
  const input = reveal.ins[envelopes[0].inputIndex];
  return { reveal, launch, input };
}
function inspect(inputs) {
  const { reveal, launch, input } = checkedLaunch(inputs);
  const commit = parseWire(inputs.commitHex);
  const parentId = Buffer.from(input.hash).reverse().toString('hex');
  const output = commit.outs[input.index];
  check(
    !commit.isCoinbase() &&
      parentId === commit.getId() &&
      output?.script.length === 34 &&
      output.script[0] === 0x51 &&
      output.script[1] === 32,
    'The reveal does not spend this commitment’s Taproot output.',
  );
  // bitcoinjs validates the control block path, internal key tweak and parity against the actual prevout.
  payments.p2tr({ output: output.script, witness: input.witness });
  const { ownerFingerprint, manifestDigest, solanaWireDigest } = launch.attestation;
  const result = {
    algorithm: 'ML-DSA-44',
    ownerFingerprint,
    manifestDigest,
    launchTx: launch.signature,
    solanaWireDigest,
    inscriptionId: inputs.inscriptionId,
    commit: transactionSummary(commit),
    reveal: transactionSummary(reveal),
    signatureBytes: 2420,
  };
  return { result, key: Buffer.from(launch.manifest.owner, 'base64') };
}
export function inspectBitcoinReceiptInputs(inputs) {
  return inspect(inputs).result;
}
function message(result, role) {
  const { commit, reveal } = result;
  return Buffer.from(
    [
      format,
      role,
      result.manifestDigest,
      result.launchTx,
      result.solanaWireDigest,
      result.inscriptionId,
      commit.txid,
      commit.wtxid,
      commit.wireDigest,
      reveal.txid,
      reveal.wtxid,
      reveal.wireDigest,
    ].join('\n'),
    'utf8',
  );
}
export function signBitcoinOwnerReceipt(inputs, ownerPem) {
  const { result, key } = inspect(inputs);
  const authorization = {};
  for (const role of ['commit', 'reveal']) {
    const bytes = message(result, role),
      sig = signOwnerMessage(ownerPem, bytes, key.toString('base64'));
    check(verifyMlDsa44(key, bytes, sig), 'This ownership key does not match the Bitcoin genesis.');
    authorization[role + 'Signature'] = sig.toString('base64');
  }
  return {
    format,
    inscriptionId: result.inscriptionId,
    commitHex: inputs.commitHex,
    revealHex: inputs.revealHex,
    ...authorization,
  };
}
export function verifyBitcoinOwnerReceipt(receipt, expectedInscriptionId) {
  check(
    receipt?.format === format &&
      Object.keys(receipt).length === receiptKeys.length &&
      receiptKeys.every((k) => Object.hasOwn(receipt, k)),
    'Unexpected Bitcoin owner receipt format or fields.',
  );
  check(
    !expectedInscriptionId || receipt.inscriptionId === expectedInscriptionId,
    'Receipt belongs to a different inscription.',
  );
  const { result, key } = inspect(receipt);
  for (const role of ['commit', 'reveal']) {
    const value = receipt[role + 'Signature'];
    check(
      typeof value === 'string' && value.length === 3228,
      'Missing Bitcoin ' + role + ' owner signature.',
    );
    const sig = Buffer.from(value, 'base64');
    check(
      isMlDsa44Key(key) &&
        sig.length === 2420 &&
        sig.toString('base64') === value &&
        verifyMlDsa44(key, message(result, role), sig),
      'Bitcoin ' + role + ' owner signature differs.',
    );
  }
  return result;
}
export async function readBitcoinReceiptInputs(inscriptionId, { signal } = {}) {
  check(
    typeof inscriptionId === 'string' && /^[a-f0-9]{64}i0$/.test(inscriptionId),
    'Use the Bitcoin genesis inscription ID.',
  );
  const options = { includeRaw: true, verifyWitness: true, signal };
  function confirmed(record) {
    check(
      record.merkleVerified && record.crossChecked && record.confirmations >= 6,
      'Both Bitcoin transactions need six confirmations and corroborated inclusion.',
    );
    const tx = parseWire(record.rawHex);
    check(
      !tx.hasWitnesses() || record.witnessVerified,
      'The Bitcoin transaction witness is not yet verified.',
    );
  }
  const reveal = await getBitcoinTransaction(inscriptionId, options);
  confirmed(reveal);
  const { input } = checkedLaunch({ inscriptionId, revealHex: reveal.rawHex });
  const id = Buffer.from(input.hash).reverse().toString('hex');
  const commit = await getBitcoinTransaction(id, options);
  confirmed(commit);
  const inputs = { inscriptionId, commitHex: commit.rawHex, revealHex: reveal.rawHex };
  inspectBitcoinReceiptInputs(inputs);
  return inputs;
}
