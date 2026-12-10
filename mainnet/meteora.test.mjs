import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, Transaction } from '@solana/web3.js';
import { DYNAMIC_BONDING_CURVE_PROGRAM_ID } from '@meteora-ag/dynamic-bonding-curve-sdk';
import { MAINNET, MAINNET_TEMPLATE, buildLaunchTransaction, parseWbtc, prepareLaunch } from './meteora.mjs';
import { configurationParameters } from './meteora-operator.mjs';
import { checkedCreatorTerms } from '../web/launch-draft.mjs';

import { bank, sampleOperatorInput } from '../demo/launch-fixture.mjs';

const fresh = () => Keypair.generate().publicKey;
test('DBC launch constructor uses the real SDK, commits both allocations, and leaves all signatures empty', async () => {
  const {conn,client,template,input} = bank();
  const draft = await buildLaunchTransaction(client,conn,{...template,feeBps:25},{...input,feeBps:25});
  assert.equal(draft.feeBps,25);
  assert.equal(draft.creatorTradingFeePercentage,42);
  assert.equal(draft.poolCreationFeeLamports,'1234567');
  await assert.rejects(buildLaunchTransaction(client,conn,{...template,feeBps:300},{...input,feeBps:300}),/Selected trading fee/);
  await assert.rejects(buildLaunchTransaction(client,conn,{...template,feeBps:25},{...input,feeBps:26}),/Selected trading fee/);
  const tx = Transaction.from(Buffer.from(draft.transactionBase64,'base64'));
  assert.deepEqual(tx.instructions.map(ix=>ix.programId.toBase58()),
    [MAINNET.dbcProgram,'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr']);
  assert.equal(tx.instructions.at(-1).data.toString(),draft.memo);
  assert.equal(draft.manifest.solanaAllocation,template.solanaAllocation);
  assert.equal(draft.manifest.cap,template.cap);
  assert.deepEqual(new Set(tx.signatures.map(x=>x.publicKey.toBase58())),new Set([input.mint,input.creator]));
  assert.ok(tx.signatures.every(x=>x.signature === null));
  const buy = await buildLaunchTransaction(client,conn,template,{...input,firstBuyWbtc:'0.00000100',slippageBps:50});
  const buyTx = Transaction.from(Buffer.from(buy.transactionBase64,'base64'));
  assert.equal(buyTx.instructions.filter(ix=>ix.programId.equals(DYNAMIC_BONDING_CURVE_PROGRAM_ID)).length, 2);
  assert.ok(BigInt(buy.firstBuyEstimate) >= BigInt(buy.minimumBaseOut) && BigInt(buy.minimumBaseOut) > 0n);
  assert.equal(buy.firstBuyWbtc,'100');
  await assert.rejects(buildLaunchTransaction(client,conn,{...template,configHash:'f'.repeat(64)},input),/digest/);
  await assert.rejects(buildLaunchTransaction(client,conn,template,{...input,firstBuyWbtc:'0.03'}),/minimum/);
  await assert.rejects(buildLaunchTransaction(client,conn,{...template,solanaAllocation:'2'},input),/fixed allocation/);
});

test('creator fee review displays only finalized terms for the exact selected config, digest and rate', () => {
  const pin = { config: fresh().toBase58(), configHash: '0'.repeat(64), feeBps: 25 };
  const proof = { ...pin, creatorTradingFeePercentage: 0, poolCreationFeeLamports: '0', slot: 789 };
  assert.deepEqual(checkedCreatorTerms(pin, proof), { share: 0, lamports: '0', slot: 789 });
  for (const different of [{ config: fresh().toBase58() }, { configHash: '1'.repeat(64) }, { feeBps: 26 }])
    assert.throws(() => checkedCreatorTerms(pin, { ...proof, ...different }), /does not match/);
  for (const missing of [{ creatorTradingFeePercentage: null }, { creatorTradingFeePercentage: 101 },
    { poolCreationFeeLamports: '-1' }, { slot: null }])
    assert.throws(() => checkedCreatorTerms(pin, { ...proof, ...missing }), /incomplete/);
});

test('WBTC amounts use eight decimals, and an unpublished template prevents wallet preparation', async () => {
  assert.equal(parseWbtc('0.00000001'),1n);
  assert.equal(parseWbtc('1.23456789'),123456789n);
  for (const value of ['1e-8','1.000000001','-1','184467440738',NaN]) assert.throws(()=>parseWbtc(value));
  if (!MAINNET_TEMPLATE) await assert.rejects(prepareLaunch({}),/template/);
});

test('operator computes only the Solana fraction as the fixed DBC token supply', () => {
  const input = sampleOperatorInput();
  const result = configurationParameters(input);
  assert.equal(result.tokenSupply.preMigrationTokenSupply.toString(),input.solanaAllocation);
  assert.equal(result.tokenSupply.postMigrationTokenSupply.toString(),input.solanaAllocation);
  assert.equal(result.quoteMint.toBase58(),MAINNET.wbtcMint);
  assert.throws(()=>configurationParameters({...input,solanaAllocation:'1'}),/fixed allocation/);
  assert.throws(()=>configurationParameters({...input,feeClaimer:null}),/explicit/);
});
