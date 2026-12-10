// Publish one memo on Solana Devnet using an explicitly supplied test-only payer.
// The saved candidate contains only a signed public transaction and makes retries idempotent.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction } from '@solana/web3.js';
import bs58 from 'bs58';
const {
  values: { key, dir, pending },
} = parseArgs({
  options: { key: { type: 'string' }, dir: { type: 'string' }, pending: { type: 'string' } },
  strict: true,
});
assert(
  key && dir && pending,
  'Pass --key DEVNET_KEY_FILE --dir EVIDENCE_DIRECTORY --pending PRIVATE_CANDIDATE_FILE'
);
const endpoint = 'https://api.devnet.solana.com';
const connection = new Connection(endpoint, 'finalized');
const genesisHash = await connection.getGenesisHash();
assert.equal(genesisHash, 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG');
const replay = await readFile(join(dir, 'replay.json'));
const sha256 = createHash('sha256').update(replay).digest('hex');
const memo = 'kilnmark/0.1 checkpoint sha256(replay.json)=' + sha256;
const keypair = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(key, 'utf8'))));
const memoProgram = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const output = join(dir, 'devnet-anchor.json');
let candidate;
async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}
const existing = await readJson(output);
if (existing) assert.equal(existing.sha256, sha256, 'Evidence has changed since the prior checkpoint');
candidate = await readJson(pending);
if (!candidate && !existing) {
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
  const tx = new Transaction({ feePayer: keypair.publicKey, blockhash, lastValidBlockHeight }).add(
    new TransactionInstruction({
      programId: new PublicKey(memoProgram),
      keys: [{ pubkey: keypair.publicKey, isSigner: true, isWritable: false }],
      data: Buffer.from(memo),
    })
  );
  const { value: fee } = await connection.getFeeForMessage(tx.compileMessage(), 'confirmed');
  const balance = await connection.getBalance(keypair.publicKey, 'confirmed');
  assert(fee && balance >= fee, 'Devnet fee funding needed');
  tx.sign(keypair);
  candidate = {
    sha256,
    signer: keypair.publicKey.toBase58(),
    signature: bs58.encode(tx.signature),
    raw: tx.serialize().toString('base64'),
    blockhash,
    lastValidBlockHeight,
  };
  await writeFile(resolve(pending), JSON.stringify(candidate), { mode: 0o600, flag: 'wx' });
}
const signature = existing?.signature || candidate.signature;
if (candidate) {
  assert.equal(candidate.sha256, sha256);
  assert.equal(candidate.signer, keypair.publicKey.toBase58());
}
const seen = (await connection.getSignatureStatuses([signature], { searchTransactionHistory: true }))
  .value[0];
if (!seen && !existing) {
  const raw = Buffer.from(candidate.raw, 'base64');
  assert(Transaction.from(raw).verifySignatures());
  assert.equal(
    await connection.sendRawTransaction(raw, { preflightCommitment: 'confirmed', maxRetries: 4 }),
    signature
  );
}
if (seen?.confirmationStatus !== 'finalized' && candidate) {
  const result = await connection.confirmTransaction(
    { signature, blockhash: candidate.blockhash, lastValidBlockHeight: candidate.lastValidBlockHeight },
    'finalized'
  );
  assert.equal(result.value.err, null);
}
const tx = await connection.getParsedTransaction(signature, {
  commitment: 'finalized',
  maxSupportedTransactionVersion: 0,
});
assert(tx && tx.meta && tx.meta.err === null, 'Checkpoint did not finalize successfully');
assert.equal(tx.transaction.signatures.length, 1);
assert.equal(tx.transaction.signatures[0], signature);
assert.equal(tx.transaction.message.accountKeys[0].pubkey.toBase58(), keypair.publicKey.toBase58());
assert.equal(tx.transaction.message.instructions.length, 1);
const instruction = tx.transaction.message.instructions[0];
assert.equal(instruction.programId.toBase58(), memoProgram);
assert.equal(instruction.parsed, memo);
assert.equal(tx.meta.preBalances[0] - tx.meta.postBalances[0], tx.meta.fee);
const record = {
  network: 'Solana Devnet',
  cluster: 'devnet',
  genesisHash,
  commitment: 'finalized',
  algorithm: 'SHA-256',
  artifact: 'replay.json',
  sha256,
  digest: sha256,
  memo,
  signature,
  slot: tx.slot,
  blockTime: tx.blockTime,
  signer: keypair.publicKey.toBase58(),
  feeLamports: tx.meta.fee,
  transferredLamports: 0,
  explorerUrl: 'https://explorer.solana.com/tx/' + signature + '?cluster=devnet',
  verifiedAt: new Date().toISOString(),
};
const wire = await connection.getTransaction(signature, {
  commitment: 'finalized',
  maxSupportedTransactionVersion: 0,
});
assert(wire && wire.transaction.signatures[0] === signature);
record.rawBase64 = candidate?.raw || existing?.rawBase64;
assert(record.rawBase64 && Transaction.from(Buffer.from(record.rawBase64, 'base64')).verifySignatures());
if (!existing) await writeFile(output, JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify(record));
