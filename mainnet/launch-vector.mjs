// Offline verifier for the downloadable regtest demonstration.
import { Buffer } from 'buffer';
import { Block, Transaction as BitcoinTransaction, script } from 'bitcoinjs-lib';
import { Transaction as SolanaTransaction } from '@solana/web3.js';
import { verifyBitcoinOwnerReceipt } from './bitcoin-owner-receipt.mjs';
import { checkWireBinding } from './launch-attestation.mjs';
import { decodeLaunchInscription, validateManifest } from './profile.mjs';
import { findBitcoinEnvelopes, verifyBitcoinWitness } from './bitcoin.mjs';

export const VECTOR_SCOPE = 'bitcoin-regtest / signed Solana fixture, offline';
const regtestGenesis = '0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206';
function check(ok, message) {
  if (!ok) throw Error(message);
}
export function verifyGenesisVector(vector) {
  check(
    vector?.scope === VECTOR_SCOPE && typeof vector.inscription === 'string',
    'Expected a Satfold regtest demonstration.',
  );
  const content = Buffer.from(vector.inscription);
  const { manifest, signature, attestation } = decodeLaunchInscription(content);
  check(attestation, 'Missing genesis authorization.');
  if (vector.proof != null) {
    check(
      Object.keys(vector.proof).length === Object.keys(attestation.proof).length &&
        Object.entries(attestation.proof).every(([key, value]) => vector.proof[key] === value),
      'Downloadable signature proof differs from the attested inscription.',
    );
  }
  check(
    typeof vector.solanaWireBase64 === 'string' && vector.solanaWireBase64.length <= 1644,
    'Invalid offline Solana wire.',
  );
  const wire = Buffer.from(vector.solanaWireBase64, 'base64');
  checkWireBinding(wire, signature, attestation.solanaWireDigest);
  const solana = SolanaTransaction.from(wire);
  const memo = validateManifest(manifest).memo;
  check(
    solana.verifySignatures() &&
      solana.feePayer?.toBase58() === manifest.creator &&
      solana.instructions.some(
        (i) => i.programId.toBase58() === manifest.program && i.keys[3]?.pubkey.toBase58() === manifest.mint,
      ) &&
      solana.instructions.some(
        (i) =>
          i.programId.toBase58() === 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr' &&
          i.data.toString('utf8') === memo,
      ),
    'The offline transaction signatures or issuance commitment differ.',
  );
  const btc = vector.bitcoin;
  check(
    btc &&
      Array.isArray(btc.headers) &&
      btc.headers.length <= 1000 &&
      Number.isInteger(btc.blockHeight) &&
      btc.blockHeight >= 1 &&
      btc.headers.length >= btc.blockHeight + 6,
    'Insufficient regtest confirmations.',
  );
  let previous = '0'.repeat(64),
    first,
    anchor;
  for (const [i, hex] of btc.headers.entries()) {
    check(typeof hex === 'string' && /^[0-9a-f]{160}$/.test(hex), 'Invalid regtest header length.');
    const header = Block.fromHex(hex);
    check(
      header.bits === 0x207fffff &&
        header.checkProofOfWork() &&
        Buffer.from(header.prevHash).reverse().toString('hex') === previous,
      'Regtest header chain or proof of work differs.',
    );
    previous = header.getId();
    if (i === 0) first = previous;
    if (i === btc.blockHeight) anchor = previous;
  }
  check(
    first === regtestGenesis && anchor === btc.blockHash,
    'The reveal must be anchored in the fixture’s regtest chain.',
  );
  for (const key of ['rawTransaction', 'rawCommit', 'rawBlock']) {
    check(
      typeof btc[key] === 'string' && btc[key].length <= 160000 && /^[0-9a-f]+$/.test(btc[key]),
      'Invalid regtest evidence bytes.',
    );
  }
  const reveal = BitcoinTransaction.fromHex(btc.rawTransaction),
    commit = BitcoinTransaction.fromHex(btc.rawCommit);
  check(
    reveal.getId() === btc.txid && btc.inscriptionId === btc.txid + 'i0',
    'Bitcoin reveal identifier differs.',
  );
  const block = Block.fromHex(btc.rawBlock),
    pos = block.transactions.findIndex((t) => t.getId() === btc.txid);
  check(pos > 0, 'Bitcoin reveal is absent from the supplied block.');
  verifyBitcoinWitness(
    Buffer.from(btc.rawBlock, 'hex'),
    reveal,
    { blockHash: anchor, txCount: block.transactions.length },
    { pos },
  );
  // The generator mines the commit and reveal together. The witness-validated block must contain both exact wires.
  const commitPosition = block.transactions.findIndex((tx) => tx.getId() === commit.getId());
  check(
    commitPosition > 0 &&
      commitPosition < pos &&
      block.transactions[commitPosition].toHex() === btc.rawCommit,
    'Bitcoin commit bytes must precede the reveal in the witness-validated regtest block.',
  );
  const envelopes = findBitcoinEnvelopes(reveal);
  check(
    envelopes.length === 1 &&
      envelopes[0].canonicalEnvelope &&
      envelopes[0].contentType === 'application/json' &&
      Buffer.from(envelopes[0].body).equals(content),
    'Bitcoin witness differs from the signed genesis.',
  );
  const input = reveal.ins[envelopes[0].inputIndex],
    out = commit.outs[input.index];
  check(
    Buffer.from(input.hash).reverse().toString('hex') === commit.getId() &&
      out?.script.length === 34 &&
      out.script[0] === 0x51 &&
      out.script[1] === 32,
    'Bitcoin reveal did not spend the supplied Taproot commitment.',
  );
  const ops = script.decompile(input.witness.at(-2));
  check(
    ops && ops.every((op) => typeof op === 'number' || op.length <= 520),
    'Oversized inscription data push.',
  );
  check(reveal.outs[0].value === 10000n, 'Unexpected reveal postage.');
  if (vector.bitcoinOwnerReceipt !== undefined) {
    const receipt = vector.bitcoinOwnerReceipt;
    check(
      receipt?.commitHex === btc.rawCommit && receipt.revealHex === btc.rawTransaction,
      'Detached receipt differs from included Bitcoin wires.',
    );
    verifyBitcoinOwnerReceipt(receipt, btc.inscriptionId);
  }
  return attestation;
}
