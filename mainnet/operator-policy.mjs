import { MAX_FEE_BPS, MIN_FEE_BPS } from './trading-fee.mjs';
function number(value, label, places, min, max) {
  const precision = places ? '(?:\\.\\d{1,' + places + '})?' : '';
  if (typeof value !== 'string' || !new RegExp('^(?:0|[1-9]\\d*)' + precision + '$').test(value)) {
    throw Error('Enter ' + label + ' with up to ' + places + ' decimal places.');
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max)
    throw Error(label + ' must be between ' + min + ' and ' + max + '.');
  return n;
}
export function policyFromFields(fields) {
  const fee = number(fields.fee, 'curve trading fee in basis points', 0, MIN_FEE_BPS, MAX_FEE_BPS);
  const poolCreationFee = number(fields.creation, 'pool creation fee in SOL', 9, 0, 100);
  if (poolCreationFee !== 0 && poolCreationFee < 0.001)
    throw Error('Set the pool creation fee to zero or at least 0.001 SOL.');
  const creatorTradingFeePercentage = number(fields.share, 'creator fee share', 0, 0, 100);
  const migrationQuoteThreshold = number(
    fields.threshold,
    'migration threshold in WBTC',
    8,
    0.00000001,
    21000000,
  );
  const percentageSupplyOnMigration = number(fields.migration, 'supply percentage at migration', 0, 1, 99);
  return {
    feeClaimer: fields.feeClaimer.trim(),
    leftoverReceiver: fields.leftoverReceiver.trim(),
    curve: {
      token: {
        tokenType: 0,
        tokenBaseDecimal: 6,
        tokenQuoteDecimal: 8,
        tokenAuthorityOption: 1,
        totalTokenSupply: 500000000,
        leftover: 0,
      },
      fee: {
        baseFeeParams: {
          baseFeeMode: 0,
          feeSchedulerParam: { startingFeeBps: fee, endingFeeBps: fee, numberOfPeriod: 0, totalDuration: 0 },
        },
        dynamicFeeEnabled: false,
        collectFeeMode: 0,
        creatorTradingFeePercentage,
        poolCreationFee,
        enableFirstSwapWithMinFee: false,
      },
      migration: {
        migrationOption: 1,
        migrationFeeOption: 6,
        migratedPoolFee: { collectFeeMode: 0, dynamicFee: 0, poolFeeBps: fee },
        migrationFee: { feePercentage: 0, creatorFeePercentage: 0 },
      },
      liquidityDistribution: {
        partnerPermanentLockedLiquidityPercentage: 0,
        partnerLiquidityPercentage: 0,
        creatorPermanentLockedLiquidityPercentage: 100,
        creatorLiquidityPercentage: 0,
      },
      lockedVesting: {
        totalLockedVestingAmount: 0,
        numberOfVestingPeriod: 0,
        cliffUnlockAmount: 0,
        totalVestingDuration: 0,
        cliffDurationFromMigrationTime: 0,
      },
      activationType: 0,
      percentageSupplyOnMigration,
      migrationQuoteThreshold,
    },
  };
}
