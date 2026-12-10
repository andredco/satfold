import test from 'node:test';
import assert from 'node:assert/strict';
import BN from 'bn.js';
import { Keypair } from '@solana/web3.js';
import {
  curveTradingFeeBps,
  poolTradingFeeBps,
  policyTradingFeeBps,
  readGraduatedTradingFee,
} from './trading-fee.mjs';
import { policyFromFields } from './operator-policy.mjs';
import {
  getMainnetTemplateByConfig,
  getMainnetTemplateForFee,
  getMainnetTemplates,
  saveLocalTemplate,
} from './template.mjs';
import { MAINNET_SUPPLY } from './preset.mjs';

function model(fee) {
  return {
    poolFees: {
      baseFee: {
        baseFeeMode: 0,
        firstFactor: 0,
        secondFactor: new BN(0),
        thirdFactor: new BN(0),
        cliffFeeNumerator: new BN(fee * 100000),
      },
      dynamicFee: { initialized: 0 },
    },
    migrationFeeOption: 6,
    collectFeeMode: 0,
    migratedCollectFeeMode: 0,
    migrationOption: 1,
    migratedDynamicFee: 0,
    migratedPoolBaseFeeMode: 0,
    migratedPoolFeeBps: fee,
    migratedPoolBaseFeeBytes: new Uint8Array(16),
  };
}
test('creator choice is fixed at both lifecycle stages and capped on the decoded account', () => {
  for (const fee of [25, 26, 100, 199, 299, 300]) {
    assert.equal(poolTradingFeeBps(model(fee)), fee);
    const { curve } = policyFromFields({
      fee: String(fee),
      creation: '0',
      share: '30',
      threshold: '0.1',
      migration: '20',
      feeClaimer: 'wallet',
      leftoverReceiver: 'wallet',
    });
    assert.equal(policyTradingFeeBps(curve), fee);
    assert.equal(curve.migration.migrationFeeOption, 6);
    const standardMigration = { ...curve, migration: { ...curve.migration, migrationFeeOption: 0 } };
    assert.throws(() => policyTradingFeeBps(standardMigration), /explicit fixed DAMM/);
  }
  assert.equal(curveTradingFeeBps(model(301)), 301);
  assert.equal(poolTradingFeeBps(model(301)), null);
  assert.equal(poolTradingFeeBps({ ...model(25), migrationFeeOption: 0 }), null);
  assert.equal(poolTradingFeeBps({ ...model(25), collectFeeMode: 1 }), null);
  assert.equal(poolTradingFeeBps({ ...model(25), migratedCollectFeeMode: 1 }), null);
  assert.equal(poolTradingFeeBps({ ...model(300), migratedPoolFeeBps: 200 }), null);
  assert.equal(poolTradingFeeBps({ ...model(300), migratedDynamicFee: 1 }), null);
  const dynamic = model(300);
  dynamic.poolFees.dynamicFee.initialized = 1;
  assert.equal(poolTradingFeeBps(dynamic), null);
  const scheduled = model(300);
  scheduled.poolFees.baseFee.firstFactor = 3;
  assert.equal(poolTradingFeeBps(scheduled), null);
});
test('separate origins and fee-tier pins preserve exact fee lookup and legacy genesis recognition', (t) => {
  const map = new Map(),
    location = { hostname: 'localhost' };
  const saved = Object.fromEntries(
    ['location', 'localStorage'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]),
  );
  t.after(() => {
    for (const [k, d] of Object.entries(saved)) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
  });
  Object.defineProperty(globalThis, 'location', { configurable: true, value: location });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      get length() {
        return map.size;
      },
      key: (i) => [...map.keys()][i],
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => map.set(k, v),
    },
  });
  const pin = (feeBps) => ({
    config: Keypair.generate().publicKey.toBase58(),
    configHash: 'a'.repeat(64),
    ...MAINNET_SUPPLY,
    feeBps,
  });
  const old = pin(undefined),
    a = pin(100),
    b = pin(300);
  map.set('kilnmark:mainnet:operator:active:1', JSON.stringify(old));
  saveLocalTemplate(a);
  saveLocalTemplate(b);
  assert.equal(getMainnetTemplates().length, 3);
  assert.equal(getMainnetTemplateForFee(100).config, a.config);
  assert.equal(getMainnetTemplateForFee(300).config, b.config);
  assert.equal(getMainnetTemplateForFee(200), null);
  assert.equal(getMainnetTemplateByConfig(old.config, old.configHash).config, old.config);
  assert.throws(() => saveLocalTemplate(pin(301)), /300/);
  location.hostname = 'example.com';
  assert.deepEqual(getMainnetTemplates(), []);
});

test('current graduated-pool fee follows the finalized DAMM account and validates both mints', () => {
  const mint = Keypair.generate().publicKey,
    quote = Keypair.generate().publicKey;
  const data = Buffer.alloc(1112);
  data.set([241, 154, 109, 4, 17, 177, 109, 188]);
  mint.toBuffer().copy(data, 168);
  quote.toBuffer().copy(data, 200);
  data.writeBigUInt64LE(30000000n, 8);
  assert.equal(readGraduatedTradingFee(data, mint, quote), 300);
  data.writeBigUInt64LE(40000000n, 8);
  assert.equal(readGraduatedTradingFee(data, mint, quote), 400);
  data[56] = 1;
  assert.equal(readGraduatedTradingFee(data, mint, quote), null);
  data[56] = 0;
  data.writeUInt16LE(12, 22);
  assert.equal(readGraduatedTradingFee(data, mint, quote), null);
  assert.throws(() => readGraduatedTradingFee(data, quote, mint), /mints/);
  data[0] = 0;
  assert.throws(() => readGraduatedTradingFee(data, mint, quote), /account type/);
});
