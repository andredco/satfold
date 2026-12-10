import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, TransactionMessage, VersionedTransaction, PublicKey } from '@solana/web3.js';
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import bs58 from 'bs58';
import { validateJupiterBuild, readSignedWire, amountUnits, signSolConversion } from './sol-conversion.mjs';
import { POOL_WBTC, WRAPPED_SOL } from './buy-routes.mjs';
import { validateBitcoinQuote } from './bitcoin-payment.mjs';
import { executeNativeTrade } from './native-trade.mjs';

function fixture() {
  const payer = Keypair.generate().publicKey,
    owner = payer.toBase58(),
    source = new PublicKey(WRAPPED_SOL),
    dest = new PublicKey(POOL_WBTC);
  const keys = [
    owner,
    getAssociatedTokenAddressSync(source, payer).toBase58(),
    getAssociatedTokenAddressSync(dest, payer).toBase58(),
    WRAPPED_SOL,
    POOL_WBTC,
    TOKEN_PROGRAM_ID.toBase58(),
    TOKEN_PROGRAM_ID.toBase58(),
  ];
  const b = Buffer.alloc(32);
  Buffer.from('bb64facc31c4af14', 'hex').copy(b);
  b.writeBigUInt64LE(10000000n, 8);
  b.writeBigUInt64LE(1250n, 16);
  b.writeUInt16LE(50, 24);
  const q = {
    inputMint: WRAPPED_SOL,
    outputMint: POOL_WBTC,
    inAmount: '10000000',
    outAmount: '1250',
    otherAmountThreshold: '1244',
    swapMode: 'ExactIn',
    slippageBps: 50,
    swapInstruction: {
      data: b.toString('base64'),
      programId: 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4',
      accounts: keys.map((pubkey, i) => ({ pubkey, isSigner: i === 0, isWritable: i < 3 })),
    },
  };
  return { q, args: { owner, amountRaw: '10000000', inputMint: WRAPPED_SOL, outputMint: POOL_WBTC } };
}
test('validates exact Jupiter wire amounts, owner token accounts, program, fee and slippage', () => {
  const { q, args } = fixture();
  assert.equal(validateJupiterBuild(q, args).floor, '1243');
  for (const change of [
    (m) => (m.swapInstruction.accounts[2].pubkey = args.owner),
    (m) => (m.swapInstruction.accounts[3].pubkey = POOL_WBTC),
    (m) => (m.swapInstruction.accounts[4].isSigner = true),
    (m) => (m.swapInstruction.programId = TOKEN_PROGRAM_ID.toBase58()),
    (m) => (m.otherAmountThreshold = '1100'),
    (m) => (m.outAmount = '1300'),
    (m) => (m.slippageBps = 100),
    (m) => (m.swapMode = 'ExactOut'),
    (m) => (m.otherInstructions = [{}]),
    (m) => {
      const b = Buffer.from(m.swapInstruction.data, 'base64');
      b.writeUInt16LE(200, 26);
      m.swapInstruction.data = b.toString('base64');
    },
  ]) {
    const bad = structuredClone(q);
    change(bad);
    assert.throws(() => validateJupiterBuild(bad, args));
  }
});
test('raw input decimal precision and wallet review admission', async () => {
  assert.equal(amountUnits('.00000001', 8), '1');
  assert.equal(amountUnits('987654321.012345678', 9), '987654321012345678');
  for (const v of ['0', '1e3', '1.00000000001', '-1', '18446744073709551616'])
    assert.throws(() => amountUnits(v, 8));
  assert.throws(() => signSolConversion({}, {}), /Review/);
  await assert.rejects(executeNativeTrade({}, {}), /Review/);
});
test('recovery authenticates wire bytes, signature, payer and original blockhash', () => {
  const k = Keypair.generate(),
    blockhash = Keypair.generate().publicKey.toBase58(),
    message = new TransactionMessage({
      payerKey: k.publicKey,
      recentBlockhash: blockhash,
      instructions: [],
    }).compileToV0Message();
  const t = new VersionedTransaction(message);
  t.sign([k]);
  const r = {
    wire: Buffer.from(t.serialize()).toString('base64'),
    owner: k.publicKey.toBase58(),
    blockhash,
    signature: bs58.encode(t.signatures[0]),
  };
  assert.deepEqual(readSignedWire(r), Buffer.from(t.serialize()));
  assert.throws(() => readSignedWire({ ...r, owner: blockhash }));
  assert.throws(() => readSignedWire({ ...r, blockhash: r.owner }));
  const mutated = Buffer.from(r.wire, 'base64');
  mutated[5] ^= 1;
  assert.throws(() => readSignedWire({ ...r, wire: mutated.toString('base64') }));
});
test('BTC provider estimates bind wallets, amounts, deadlines and rails, unauthenticated payable addresses stay blocked', () => {
  const data = JSON.parse(
    readFileSync(new URL('../public/evidence/bitcoin-funding-quote.json', import.meta.url)),
  ).quote;
  const request = Object.fromEntries(
    Object.entries(data.quoteRequest).filter(
      ([k]) => !['depositMode', 'confidentiality', 'quoteWaitingTimeMs', 'insured', 'appFees'].includes(k),
    ),
  );
  const now = Date.parse(data.timestamp);
  const r = validateBitcoinQuote(data, request, now);
  assert.equal(r.depositAddress, null);
  assert.equal(r.authenticated, true);
  assert.throws(
    () => validateBitcoinQuote({ ...data, quote: { ...data.quote, minAmountOut: '1' } }, request, now),
    /funding|signature/,
  );
  for (const replacement of [
    { amount: '1' },
    { recipient: Keypair.generate().publicKey.toBase58() },
    { originAsset: 'eth' },
    { refundTo: request.recipient },
    { depositType: 'INTENTS' },
    { slippageTolerance: 500 },
  ])
    assert.throws(() =>
      validateBitcoinQuote({ ...data, quoteRequest: { ...request, ...replacement } }, request, now),
    );
  assert.throws(() => validateBitcoinQuote(data, request, now + 86400000), /expired/);
  const payable = { ...request, dry: false };
  assert.throws(() => validateBitcoinQuote({ ...data, quoteRequest: payable }, payable, now), /signature/);
});
