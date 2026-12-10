import test from 'node:test';
import assert from 'node:assert/strict';
import { partnerTradingTotals, poolAccounting, summarizeEarnings } from './accounting.mjs';

test('DBC partner earnings bound per-swap rounding and never count creator or Meteora fees as partner revenue', () => {
  for (const share of [0,1,33,50,99,100]) {
    const swaps = [0n,1n,5n,27n,1001n];
    const sum = swaps.reduce((a,b) => a+b);
    const earned = swaps.reduce((n,fee) => n + fee - fee * BigInt(share) / 100n, 0n);
    const creator = sum - earned;
    const exact = partnerTradingTotals(sum, earned, creator, share);
    assert.equal(BigInt(exact.min), earned);
    assert.equal(BigInt(exact.max), earned);
    const afterClaim = partnerTradingTotals(sum, earned / 3n, creator / 4n, share);
    assert.ok(BigInt(afterClaim.min) <= earned && BigInt(afterClaim.max) >= earned);
  }
  assert.throws(() => partnerTradingTotals('0','1','0',50));
  assert.throws(() => partnerTradingTotals('12','1','1',0));
  const big = '10000000000000001';
  const row = { accounting: { trading:{min:big,max:big,unclaimed:'5'},creation:'12',tradingBase:{max:'0'} } };
  assert.equal(summarizeEarnings([row,row]).min, 2n * BigInt(big));
});

test('pool creation and trading revenue use the program’s rounding and exclude protocol and referral fees', () => {
  const pool = {
    metrics: { totalTradingQuoteFee: '300', totalTradingBaseFee: '0',
      totalProtocolQuoteFee: '600', totalProtocolBaseFee: '800' },
    partnerQuoteFee: '150', creatorQuoteFee: '150', partnerBaseFee: '0', creatorBaseFee: '0',
  };
  const config = { poolCreationFee: '1000001', creatorTradingFeePercentage: 50,
    migrationQuoteThreshold: '100', feeClaimer: { toBase58: () => 'recipient' } };
  const result = poolAccounting(pool, config);
  assert.equal(result.creation, '900001');
  assert.equal(result.feeRecipient, 'recipient');
  assert.deepEqual(result.trading, { min:'150', max:'150', unclaimed:'150' });
  assert.deepEqual(result.tradingBase, { min:'0', max:'0', unclaimed:'0' });
});
