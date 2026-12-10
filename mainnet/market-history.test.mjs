import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMarketHistory } from './market-history.mjs';

const market = { baseMint: 'base', quoteMint: 'wbtc' };
function payload(rows, reversed = false) {
  return {
    data: { attributes: { ohlcv_list: rows } },
    meta: { base: { address: reversed ? 'wbtc' : 'base' }, quote: { address: reversed ? 'base' : 'wbtc' } },
  };
}
test('market candles are chronological, bound to both mints, and quoted in WBTC per token', () => {
  const rows = [
    [30, 4, 8, 2, 5, 10],
    [20, 2, 5, 1, 4, 5],
  ];
  const candles = parseMarketHistory(payload(rows), market);
  assert.deepEqual(
    candles.map((x) => x.time),
    [20, 30],
  );
  assert.deepEqual(parseMarketHistory(payload(rows, true), market)[1], {
    time: 30,
    open: 0.25,
    high: 0.5,
    low: 0.125,
    close: 0.2,
  });
  assert.throws(
    () => parseMarketHistory(payload(rows), { baseMint: 'impostor', quoteMint: 'wbtc' }),
    /mints/,
  );
  assert.throws(() => parseMarketHistory(payload([[20, 2, 3, 1, 9, 0]]), market), /Invalid/);
  assert.throws(() => parseMarketHistory(payload([rows[0], rows[0]]), market), /Invalid/);
  assert.deepEqual(parseMarketHistory(payload([]), market), []);
});
