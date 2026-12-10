// Independently confirm the public checkpoint. Requires only Node's built-in libraries.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

async function devnet(method, params) {
  const response = await fetch('https://api.devnet.solana.com', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error('Solana Devnet returned HTTP ' + response.status);
  const json = await response.json();
  if (json.error) throw new Error(JSON.stringify(json.error));
  return json.result;
}
export async function checkAnchor(dir) {
  const anchor = JSON.parse(await readFile(join(dir, 'devnet-anchor.json'), 'utf8'));
  const digest = createHash('sha256')
    .update(await readFile(join(dir, 'replay.json')))
    .digest('hex');
  assert.equal(anchor.sha256, digest);
  assert.equal(await devnet('getGenesisHash', []), 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG');
  const opts = { commitment: 'finalized', maxSupportedTransactionVersion: 0 };
  const [tx, wire] = await Promise.all([
    devnet('getTransaction', [anchor.signature, { ...opts, encoding: 'jsonParsed' }]),
    devnet('getTransaction', [anchor.signature, { ...opts, encoding: 'base64' }]),
  ]);
  assert(tx && tx.meta?.err === null);
  assert.equal(tx.transaction.signatures.length, 1);
  assert.equal(tx.transaction.signatures[0], anchor.signature);
  assert.equal(tx.slot, anchor.slot);
  assert.equal(tx.meta.fee, anchor.feeLamports);
  assert.equal(tx.transaction.message.accountKeys[0].pubkey, anchor.signer);
  assert.equal(tx.meta.preBalances[0] - tx.meta.postBalances[0], tx.meta.fee);
  const instructions = tx.transaction.message.instructions;
  assert.equal(instructions.length, 1);
  assert.equal(instructions[0].programId, 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
  assert.equal(instructions[0].parsed, 'kilnmark/0.1 checkpoint sha256(replay.json)=' + digest);
  assert.equal(wire.transaction[0], anchor.rawBase64);
  console.log(
    'Verified public Solana Devnet checkpoint at finalized slot',
    tx.slot,
    'for archive SHA-256',
    digest
  );
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await checkAnchor(resolve(process.argv[2] || 'public/evidence'));
}
