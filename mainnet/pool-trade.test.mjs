import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { Keypair, SystemProgram, Transaction } from '@solana/web3.js';
import { checkPoolQuote, validateSignedPoolSwap, signAndSendPoolBuy } from './pool-trade.mjs';
import { MAINNET } from './meteora.mjs';

const entry = { mint: 'mint', pool: 'pool', config: 'config', configHash: 'digest', decimals: 6 };
const quote = {
  baseMint: entry.mint,
  pool: entry.pool,
  config: entry.config,
  configHash: entry.configHash,
  quoteMint: MAINNET.wbtcMint,
  baseDecimals: 6,
  minimumAmountOut: '9900',
  amountOut: '10000',
};
test('wallet review binds the canonical pool, both mints, exact pin and positive minimum output', () => {
  assert.doesNotThrow(() => checkPoolQuote(entry, quote));
  for (const change of [
    { pool: 'other' },
    { config: 'other' },
    { configHash: 'other' },
    { quoteMint: 'other' },
    { baseMint: 'other' },
    { baseDecimals: 8 },
    { minimumAmountOut: '0' },
    { minimumAmountOut: '10001' },
  ])
    assert.throws(() => checkPoolQuote(entry, { ...quote, ...change }));
});
test('only a fresh registered pool simulation can reach signing and the exact message must be signed', async () => {
  await assert.rejects(
    signAndSendPoolBuy({ wire: 'bad' }, {}, () => {}, {}),
    /Simulate a fresh/,
  );
  const signer = Keypair.generate(),
    dest = Keypair.generate().publicKey;
  const tx = new Transaction({
    feePayer: signer.publicKey,
    recentBlockhash: Keypair.generate().publicKey.toBase58(),
  }).add(SystemProgram.transfer({ fromPubkey: signer.publicKey, toPubkey: dest, lamports: 1 }));
  const expected = Buffer.from(tx.serializeMessage());
  assert.throws(() => validateSignedPoolSwap(tx, expected), /signature/);
  tx.sign(signer);
  assert.equal(typeof validateSignedPoolSwap(tx, expected), 'string');
  tx.recentBlockhash = Keypair.generate().publicKey.toBase58();
  tx.sign(signer);
  assert.throws(() => validateSignedPoolSwap(tx, expected), /changed/);
});
