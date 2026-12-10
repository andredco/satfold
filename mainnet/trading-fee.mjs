// Meteora's minimum fixed DBC fee is 25 bps. Satfold caps each supported pool at 3%.
export const MIN_FEE_BPS = 25;
export const MAX_FEE_BPS = 300;
export function requireFeeBps(value) {
  if (!Number.isInteger(value) || value < MIN_FEE_BPS || value > MAX_FEE_BPS)
    throw Error('Choose a fixed Meteora trading fee from 25 to 300 basis points (0.25%–3.00%).');
  return value;
}

// Current fixed curve fee for market display, including external/legacy pools.
export function curveTradingFeeBps(config) {
  const base = config.poolFees.baseFee;
  if (
    (base.baseFeeMode !== 0 && base.baseFeeMode !== 1) ||
    base.firstFactor !== 0 ||
    !base.secondFactor.isZero() ||
    !base.thirdFactor.isZero() ||
    config.poolFees.dynamicFee.initialized !== 0
  )
    return null;
  const numerator = BigInt(base.cliffFeeNumerator.toString());
  return numerator < 1000000000n ? Number(numerator) / 100000 : null;
}

// Both stages must implement the launchpad's same fixed WBTC-collected rate.
export function poolTradingFeeBps(config) {
  const bps = curveTradingFeeBps(config);
  if (
    !Number.isInteger(bps) ||
    bps < MIN_FEE_BPS ||
    bps > MAX_FEE_BPS ||
    config.collectFeeMode !== 0 ||
    config.poolFees.baseFee.baseFeeMode !== 0 ||
    config.migrationOption !== 1
  )
    return null;
  // Standard migration codes check an external DAMM config's base fee. Only
  // customizable migration commits the complete post-graduation fee settings.
  if (
    config.migrationFeeOption !== 6 ||
    config.migratedCollectFeeMode !== 0 ||
    config.migratedDynamicFee !== 0 ||
    config.migratedPoolBaseFeeMode !== 0 ||
    !config.migratedPoolBaseFeeBytes.every((n) => n === 0)
  )
    return null;
  return config.migratedPoolFeeBps === bps ? bps : null;
}
export function policyTradingFeeBps(curve) {
  const base = curve.fee.baseFeeParams;
  const fixed = base.feeSchedulerParam;
  const fee = requireFeeBps(fixed?.startingFeeBps);
  if (
    base.baseFeeMode !== 0 ||
    fixed.endingFeeBps !== fee ||
    fixed.numberOfPeriod !== 0 ||
    fixed.totalDuration !== 0 ||
    curve.fee.dynamicFeeEnabled !== false ||
    curve.fee.collectFeeMode !== 0
  )
    throw Error('Use a constant WBTC-collected fee with dynamic fees disabled.');
  const migration = curve.migration;
  const custom = migration.migratedPoolFee;
  if (
    migration.migrationOption !== 1 ||
    migration.migrationFeeOption !== 6 ||
    !custom ||
    custom.dynamicFee !== 0 ||
    custom.collectFeeMode !== 0 ||
    (custom.baseFeeMode ?? 0) !== 0 ||
    custom.marketCapFeeSchedulerParams ||
    custom.poolFeeBps !== fee
  ) {
    throw Error('Set an explicit fixed DAMM v2 trading fee matching the curve, with dynamic fees disabled.');
  }
  return fee;
}

// DAMM v2 Pool's packed account prefix, from Meteora's DBC-pinned DAMM IDL:
// https://github.com/MeteoraAg/dynamic-bonding-curve/blob/4d8f638bca11ddd6e9a84bde3d8077abd4fbc127/idls/damm_v2.json
// Operator-authorized AMM fee updates can change the actual swap fee after graduation.
export function readGraduatedTradingFee(data, baseMint, quoteMint) {
  const discriminator = [241, 154, 109, 4, 17, 177, 109, 188];
  if (
    data.length < 232 ||
    !discriminator.every((v, i) => data[i] === v) ||
    !baseMint.toBuffer().equals(data.subarray(168, 200)) ||
    !quoteMint.toBuffer().equals(data.subarray(200, 232))
  ) {
    throw Error('Graduated DAMM account type or mints differ from the launch.');
  }
  const feeMode = data[16],
    dynamic = data[56];
  if (
    (feeMode !== 0 && feeMode !== 1) ||
    dynamic !== 0 ||
    data.readUInt16LE(22) !== 0 ||
    data.readBigUInt64LE(24) !== 0n ||
    data.readBigUInt64LE(32) !== 0n
  )
    return null;
  const numerator = data.readBigUInt64LE(8);
  return numerator < 1000000000n ? Number(numerator) / 100000 : null;
}
