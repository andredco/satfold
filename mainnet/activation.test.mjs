import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { Connection, Keypair, PublicKey, Transaction } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { DynamicBondingCurveClient } from '@meteora-ag/dynamic-bonding-curve-sdk';
import BN from 'bn.js';
import bs58 from 'bs58';
import { MAINNET, MAINNET_SUPPLY, getMainnetTemplate, getMainnetTemplateForFee, getMainnetTemplateScope } from './meteora.mjs';
import { reviewConfiguration, signConfiguration, savedConfigurationReceipt, submitConfiguration,
  checkConfiguration, activateConfiguration, validateConfigurationWire, checkImportedConfiguration, activateImportedConfiguration } from './activation.mjs';
import { policyFromFields } from './operator-policy.mjs';
import { configurationParameters } from './configuration.mjs';

function fields() {
  return { fee: '25', creation: '0', share: '0', graduate: '25', threshold: '0.1', migration: '20',
    feeClaimer: Keypair.generate().publicKey.toBase58(), leftoverReceiver: Keypair.generate().publicKey.toBase58() };
}

test('operator accepts decimal fields without rounding and rejects changed product supply', () => {
  const form = fields(), policy = policyFromFields(form);
  assert.equal(policy.curve.migrationQuoteThreshold, 0.1);
  assert.equal(policy.curve.token.totalTokenSupply, 500000000);
  for (const data of [{fee:''},{fee:'2.5'},{creation:'0.000000001'},{creation:'1e-3'},
    {share:'101'},{fee:'301'},{threshold:'0.123456789'},{migration:'0'}]) {
    assert.throws(() => policyFromFields({...form,...data}));
  }
  const input = { ...MAINNET_SUPPLY, ...policy, payer: form.feeClaimer, config: form.leftoverReceiver };
  assert.throws(() => configurationParameters({...input,cap:'2000000000000000'}), /fixed allocation/);
  for (const token of [{totalTokenSupply:700000000},{tokenBaseDecimal:9},{tokenQuoteDecimal:9}]) {
    assert.throws(() => configurationParameters({...input,curve:{...policy.curve,token:{...policy.curve.token,...token}}}));
  }
});

// Mock every RPC and sign only offline synthetic snapshots. No fixture has a valid network blockhash.
test('wallet review, exact-wire retry, finalized account check and localhost activation', async t => {
  const map = new Map(), policy = policyFromFields(fields());
  const location = { hostname: 'localhost' };
  const descriptors = Object.fromEntries(['location','localStorage'].map(k => [k, Object.getOwnPropertyDescriptor(globalThis,k)]));
  Object.defineProperties(globalThis,{
    location:{configurable:true,value:location},
    localStorage:{configurable:true,value:{get length(){return map.size},key:i=>[...map.keys()][i],getItem:key=>map.get(key)??null,setItem:(k,v)=>map.set(k,v)}},
  });
  t.after(() => {
    for (const [key,descriptor] of Object.entries(descriptors)) {
      if (descriptor) Object.defineProperty(globalThis,key,descriptor); else delete globalThis[key];
    }
  });
  const connection = new Connection(MAINNET.rpc, 'finalized');
  const sdk = new DynamicBondingCurveClient(connection, 'finalized');
  const coder = sdk.program.coder.accounts;
  const { discriminator, layout } = coder.accountLayouts.get('poolConfig');
  const data = Buffer.alloc(coder.size('poolConfig'));
  Buffer.from(discriminator).copy(data);
  const model = coder.decode('poolConfig', data);
  Object.assign(model, { quoteMint:new PublicKey(MAINNET.wbtcMint), feeClaimer:new PublicKey(policy.feeClaimer),
    leftoverReceiver:new PublicKey(policy.leftoverReceiver), tokenDecimal:6, fixedTokenSupplyFlag:1, tokenType:0,
    tokenUpdateAuthority:1, migrationOption:1, migrationFeeOption:6, migratedPoolFeeBps:25, preMigrationTokenSupply:new BN(MAINNET_SUPPLY.solanaAllocation),
    postMigrationTokenSupply:new BN(MAINNET_SUPPLY.solanaAllocation) });
  model.poolFees.baseFee.cliffFeeNumerator = new BN(2500000);
  layout.encode(model,data.subarray(8));
  const mintData = Buffer.alloc(82); mintData[44]=8; mintData[45]=1;
  const keypair = Keypair.generate();
  const blockhash = Keypair.generate().publicKey.toBase58();
  const wallet = { publicKey:keypair.publicKey, signTransaction:async tx => { tx.partialSign(keypair); return tx; } };
  let chainStatus=null, sent=0, saved, changed=false, historyAltered=false;
  const rpc = (name, fn) => t.mock.method(Connection.prototype,name,fn);
  rpc('getGenesisHash',async function () { this.getBlockHeight = async () => 10; return MAINNET.genesisHash; });
  rpc('getLatestBlockhash',async()=>({blockhash,lastValidBlockHeight:20}));
  rpc('getBalanceAndContext',async()=>({context:{slot:12},value:10000000}));
  rpc('getEpochInfo',async()=>({epoch:1}));
  rpc('getAccountInfo',async key=>key.toBase58()===MAINNET.wbtcMint?{data:mintData,owner:TOKEN_PROGRAM_ID}:null);
  rpc('getFeeForMessage',async()=>({value:10000}));
  rpc('simulateTransaction',async()=>({context:{slot:13},value:{err:null,accounts:[
    {lamports:9800000},{owner:MAINNET.dbcProgram,data:[data.toString('base64'),'base64']}]}}));
  rpc('getSignatureStatuses',async()=>({value:[chainStatus]}));
  rpc('getTransaction',async()=>{
    const tx=Transaction.from(Buffer.from(saved.wire,'base64'));
    return {slot:18, meta:{err:null}, transaction:{message:tx.compileMessage(),
      signatures:tx.signatures.map(x=>historyAltered?'changed':bs58.encode(x.signature))}};
  });
  rpc('getAccountInfoAndContext',async()=>{
    const observed = Buffer.from(data);
    if(changed) observed[observed.length-1]^=1;
    return {context:{slot:19},value:{data:observed,executable:false,owner:new PublicKey(MAINNET.dbcProgram)}};
  });
  rpc('sendRawTransaction',async wire=>{
    assert.equal(wire.toString('base64'), saved.wire); sent++;
    assert.equal(Transaction.from(wire).instructions.length,1);
    chainStatus={confirmationStatus:'confirmed',err:null,slot:18};
    return saved.signature;
  });
  assert.equal(getMainnetTemplate(),null);
  model.postMigrationTokenSupply = new BN('700000000000000');
  layout.encode(model, data.subarray(8));
  await assert.rejects(reviewConfiguration(policy, wallet.publicKey.toBase58()), /fixed supply/);
  model.postMigrationTokenSupply = new BN(MAINNET_SUPPLY.solanaAllocation);
  layout.encode(model, data.subarray(8));
  const review=await reviewConfiguration(policy,wallet.publicKey.toBase58());
  assert.equal(review.simulatedDebitLamports,200000);
  await assert.rejects(signConfiguration({...review},wallet), /Review/);
  saved = await signConfiguration(review,wallet);
  assert.equal(sent,0);
  assert.deepEqual(savedConfigurationReceipt(),saved);
  await assert.rejects(submitConfiguration({...saved,lastValidBlockHeight:999999}),/saved configuration receipt/);
  await assert.rejects(validateConfigurationWire(connection,{...saved,input:{...saved.input,feeClaimer:wallet.publicKey.toBase58()}}),/differs/);
  assert.equal((await submitConfiguration(saved)).state,'pending');
  assert.equal((await submitConfiguration(saved)).state,'pending');
  assert.equal(sent,1);
  await assert.rejects(activateConfiguration(saved),/finalized/);
  chainStatus={confirmationStatus:'finalized',err:null,slot:18};
  changed=true;
  await assert.rejects(checkConfiguration(saved),/Finalized account differs/);
  changed=false;
  const result = await activateConfiguration(saved);
  assert.equal(result.state,'finalized');
  assert.deepEqual(getMainnetTemplate(),result.template);
  assert.equal(getMainnetTemplateScope(),'localhost');
  const exported=JSON.stringify(saved);
  map.clear();
  assert.equal(savedConfigurationReceipt(),null);
  await assert.rejects(checkImportedConfiguration('x'.repeat(33000)),/32 KiB/);
  await assert.rejects(checkImportedConfiguration('{"wire":null}'),/policy/);
  const plusFees=structuredClone(saved);
  plusFees.input.curve.fee.creatorTradingFeePercentage=50;
  await assert.rejects(checkImportedConfiguration(JSON.stringify(plusFees)),/differs/);
  historyAltered=true;
  await assert.rejects(checkImportedConfiguration(exported),/finalized transaction differs/);
  historyAltered=false;
  chainStatus={confirmationStatus:'confirmed',err:null,slot:18};
  await assert.rejects(checkImportedConfiguration(exported),/finalized configuration is required/);
  chainStatus={confirmationStatus:'finalized',err:null,slot:18};
  const imported=await checkImportedConfiguration(exported);
  assert.deepEqual(imported.template,result.template);
  await assert.rejects(submitConfiguration(imported.receipt),/saved configuration receipt/);
  assert.equal(getMainnetTemplate(),null);
  await activateImportedConfiguration(exported);
  assert.deepEqual(getMainnetTemplate(),result.template);
  assert.equal(savedConfigurationReceipt(),null);
  assert.equal(sent,1);
  // A previously finalized standard DAMM config can continue authenticating its genesis,
  // while new creators can select only a migration that commits the complete graduated fee.
  map.clear();
  const historicalSigner = Keypair.generate();
  const historical = structuredClone(saved.input);
  historical.config = historicalSigner.publicKey.toBase58();
  historical.curve.migration.migrationFeeOption = 0;
  delete historical.curve.migration.migratedPoolFee;
  assert.throws(() => configurationParameters(historical), /explicit fixed DAMM/);
  const oldTx = await sdk.partner.createConfig2(configurationParameters(historical, { replaySignedPolicy: true }));
  oldTx.feePayer = wallet.publicKey;
  oldTx.recentBlockhash = blockhash;
  oldTx.sign(keypair, historicalSigner);
  model.migrationFeeOption = 0;
  model.migratedPoolFeeBps = 0;
  layout.encode(model, data.subarray(8));
  saved = { input: historical, wire: oldTx.serialize().toString('base64'), signature: bs58.encode(oldTx.signature),
    blockhash, lastValidBlockHeight: 20, configHash: createHash('sha256').update(data).digest('hex') };
  const oldResult = await activateImportedConfiguration(JSON.stringify(saved));
  assert.equal(oldResult.state, 'finalized');
  assert.equal(getMainnetTemplate().config, historical.config);
  assert.equal(getMainnetTemplateForFee(25), null);
  assert.equal(sent, 1);
  map.set('kilnmark:mainnet:operator:receipt:1','{broken');
  assert.throws(()=>savedConfigurationReceipt(),/damaged/);
  location.hostname='example.com';
  assert.equal(getMainnetTemplate(),null);
  await assert.rejects(submitConfiguration(saved),/localhost/);
});
