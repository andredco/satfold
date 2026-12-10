import test from 'node:test';
import assert from 'node:assert/strict';
import { indexedPoolVolume, marketValuation, readLaunchMarketData } from './launch-market-data.mjs';
import { POOL_WBTC } from './buy-routes.mjs';
import { MAINNET_SUPPLY } from './preset.mjs';

function gecko(pool, a, b, volume = '0.0') {
  const token = (address) => ({ data: { id: 'solana_' + address, type: 'token' } });
  return {
    data: {
      type: 'pool',
      id: 'solana_' + pool,
      attributes: { address: pool, volume_usd: { h24: volume } },
      relationships: { base_token: token(a), quote_token: token(b) },
    },
  };
}
test('market volume is restricted to the exact Solana pool and both mints in either orientation', () => {
  const volume = (body, provider = 'GeckoTerminal') => indexedPoolVolume(body, provider, 'pool', 'mint');
  assert.equal(volume(gecko('pool', 'mint', POOL_WBTC)), 0);
  assert.equal(volume(gecko('pool', POOL_WBTC, 'mint', '12.5')), 12.5);
  assert.equal(volume(gecko('another', 'mint', POOL_WBTC)), null);
  assert.equal(volume(gecko('pool', 'mint', 'not-wbtc')), null);
  assert.equal(volume(gecko('pool', 'mint', POOL_WBTC, null)), null);
  assert.equal(volume(gecko('pool', 'mint', POOL_WBTC, '-2')), null);
  const row = {
    chainId: 'solana',
    pairAddress: 'pool',
    baseToken: { address: POOL_WBTC },
    quoteToken: { address: 'mint' },
    volume: { h24: 3 },
  };
  assert.equal(volume({ pairs: [row] }, 'DEX Screener'), 3);
  assert.equal(volume({ pairs: [{ ...row, chainId: 'wrong' }] }, 'DEX Screener'), null);
});
test('USD valuation uses base-unit precision, global genesis supply and the finalized price', async () => {
  const result = marketValuation(0.00000003, 50_000, MAINNET_SUPPLY.cap, MAINNET_SUPPLY.decimals);
  assert.ok(Math.abs(result.priceUsd - 0.0015) < 1e-15);
  assert.ok(Math.abs(result.fdvUsd - 1_500_000) < 1e-8);
  assert.equal(marketValuation(0.25, 20, '875000000', 6).fdvUsd, 4375);
  assert.equal(marketValuation(0, 50_000, '800', 6), null);
  assert.equal(marketValuation(0.25, null, '800', 6), null);
  assert.equal(marketValuation(0.25, 200, '800', -1), null);
  await assert.rejects(
    () => readLaunchMarketData({ id: 'example', mint: 'wrong', pool: 'wrong' }),
    /verified/,
  );
});

test('two consumers share one index lookup; cancellation leaves the other subscriber and the finalized timestamp intact', async (t) => {
  const slot = 19000,
    observedAt = Date.now() - 5000,
    mint = 'test-registered-mint',
    pool = 'test-registered-pool';
  const entry = {
    mint,
    pool,
    quoteMint: POOL_WBTC,
    config: 'test-config',
    configHash: 'test-hash',
    cap: MAINNET_SUPPLY.cap,
    decimals: 6,
    solanaSlot: slot - 5,
    bondingPrice: { priceWbtc: 0.00000002, slot, observedAt },
  };
  const image = 'https://gateway.example/ipfs/token';
  let priceCalls = 0,
    volumeCalls = 0,
    release;
  const pause = new Promise((resolve) => {
    release = resolve;
  });
  t.mock.method(globalThis, 'fetch', async (url) => {
    await pause;
    if (String(url).startsWith('https://api.jup.ag/')) {
      priceCalls++;
      return Response.json({ [POOL_WBTC]: { usdPrice: 50000, blockId: slot + 45, decimals: 8 } });
    }
    if (String(url).startsWith('https://api.geckoterminal.com/')) {
      volumeCalls++;
      return Response.json(gecko(pool, mint, POOL_WBTC, '289.20'));
    }
    throw Error('Unexpected request ' + url);
  });
  const controller = new AbortController();
  const options = { identity: { mint, image } };
  const first = readLaunchMarketData(entry, { ...options, signal: controller.signal });
  const second = readLaunchMarketData(entry, options);
  controller.abort();
  release();
  await assert.rejects(first, { name: 'AbortError' });
  const data = await second;
  assert.equal(data.image, image);
  assert.equal(data.priceUsd, 0.001);
  assert.equal(data.fdvUsd, 1_000_000);
  assert.equal(data.volume24hUsd, 289.2);
  assert.equal(data.stage, 'bonding');
  assert.equal(data.marketPool, pool);
  assert.equal(data.priceObservedAt, observedAt);
  assert.equal(data.priceSlot, slot);
  assert.match(data.priceSource, /Jupiter/);
  assert.equal(data.volumeSource, 'GeckoTerminal');
  assert.equal((await readLaunchMarketData(entry, options)).volume24hUsd, data.volume24hUsd);
  assert.equal(priceCalls, 1);
  assert.equal(volumeCalls, 1);
});

test('a mismatched graduated-pool snapshot and indexer outages never manufacture USD values or volume', async (t) => {
  const slot = 500000,
    mint = 'other-test-mint',
    pool = 'other-test-pool';
  const entry = {
    mint,
    pool,
    quoteMint: POOL_WBTC,
    config: 'other-config',
    configHash: 'other-hash',
    cap: MAINNET_SUPPLY.cap,
    decimals: 6,
  };
  const market = {
    pool,
    baseMint: mint,
    quoteMint: POOL_WBTC,
    config: entry.config,
    configHash: entry.configHash,
    marketPool: 'graduated-pool',
    commitment: 'finalized',
    isMigrated: true,
    spot: 0.0000005,
    priceSlot: slot,
    priceObservedAt: Date.now(),
  };
  t.mock.method(globalThis, 'fetch', async () => {
    throw Error('offline');
  });
  const result = await readLaunchMarketData(entry, { market, identity: null });
  assert.equal(result.image, null);
  assert.equal(result.priceWbtc, 0.0000005);
  assert.equal(result.fdvUsd, null);
  assert.equal(result.volume24hUsd, null);
  assert.equal(result.stage, 'graduated');
  assert.equal(result.priceSlot, slot);
  const wrong = await readLaunchMarketData(entry, {
    market: { ...market, baseMint: 'wrong', priceSlot: slot + 1 },
    identity: null,
  });
  assert.equal(wrong.marketPool, null);
  assert.equal(wrong.stage, null);
  assert.equal(wrong.priceWbtc, null);
});
