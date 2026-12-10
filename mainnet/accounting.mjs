// DBC rounds the creator's share down on *each swap*. The lifetime trading
// counter and remaining balances yield exact bounds even after fees are claimed.
export function partnerTradingTotals(totalRaw, outstandingRaw, creatorOutstandingRaw, creatorShare) {
  const total = BigInt(totalRaw), outstanding = BigInt(outstandingRaw), creator = BigInt(creatorOutstandingRaw);
  if (!Number.isInteger(creatorShare) || creatorShare < 0 || creatorShare > 100 ||
      total < 0n || outstanding < 0n || creator < 0n || total < outstanding + creator) throw Error('Inconsistent Meteora fee counters.');
  const rounded = total - total * BigInt(creatorShare) / 100n;
  const lower = rounded > outstanding ? rounded : outstanding;
  const upper = creatorShare === 100 ? 0n : total - creator;
  if (lower > upper) throw Error('Inconsistent creator and partner accounting.');
  return { min: lower.toString(), max: upper.toString(), unclaimed: outstanding.toString() };
}

export function poolAccounting(state, config) {
  const creation = BigInt(config.poolCreationFee.toString());
  const creationEarned = creation - creation / 10n;
  const fees = partnerTradingTotals(state.metrics.totalTradingQuoteFee.toString(), state.partnerQuoteFee.toString(),
    state.creatorQuoteFee.toString(), config.creatorTradingFeePercentage);
  return {
    trading: fees, creation: creationEarned.toString(), feeRecipient: config.feeClaimer.toBase58(),
    creatorShare: config.creatorTradingFeePercentage,
    liquidityThreshold: config.migrationQuoteThreshold.toString(),
    tradingBase: partnerTradingTotals(state.metrics.totalTradingBaseFee.toString(), state.partnerBaseFee.toString(),
      state.creatorBaseFee.toString(), config.creatorTradingFeePercentage),
  };
}

export function summarizeEarnings(launches) {
  let min = 0n, max = 0n, unclaimed = 0n, creation = 0n, baseFeesPresent = false;
  for (const { accounting: a } of launches) {
    min += BigInt(a.trading.min); max += BigInt(a.trading.max);
    unclaimed += BigInt(a.trading.unclaimed); creation += BigInt(a.creation);
    baseFeesPresent ||= BigInt(a.tradingBase.max) > 0n;
  }
  return { min, max, unclaimed, creation, baseFeesPresent };
}
