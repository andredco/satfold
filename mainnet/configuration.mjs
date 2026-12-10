import { PublicKey } from '@solana/web3.js';
import { buildCurve } from '@meteora-ag/dynamic-bonding-curve-sdk';
import { MAINNET } from './meteora.mjs';
import { policyTradingFeeBps } from './trading-fee.mjs';
import { assertMainnetSupply } from './preset.mjs';

function required(object, keys) {
  for (const key of keys) {
    if (object?.[key] == null) throw new Error('Missing explicit configuration field: ' + key);
  }
}

// Accept the official SDK BuildCurveParams shape. The economics in this file come from the
// operator, never from input controls on the public launchpad or example SDK fee settings.
export function configurationParameters(input, { replaySignedPolicy = false } = {}) {
  required(input, ['payer', 'config', 'feeClaimer', 'leftoverReceiver', 'cap', 'solanaAllocation', 'curve']);
  const curve = input.curve;
  required(curve, ['token', 'fee', 'migration', 'liquidityDistribution', 'lockedVesting',
    'activationType', 'percentageSupplyOnMigration', 'migrationQuoteThreshold']);
  required(curve.token, ['tokenType','tokenBaseDecimal','tokenQuoteDecimal','tokenAuthorityOption','totalTokenSupply','leftover']);
  required(curve.fee, ['baseFeeParams','dynamicFeeEnabled','collectFeeMode','creatorTradingFeePercentage',
    'poolCreationFee','enableFirstSwapWithMinFee']);
  required(curve.migration, ['migrationOption','migrationFeeOption','migrationFee']);
  required(curve.migration.migrationFee, ['feePercentage','creatorFeePercentage']);
  required(curve.liquidityDistribution, ['partnerPermanentLockedLiquidityPercentage','partnerLiquidityPercentage',
    'creatorPermanentLockedLiquidityPercentage','creatorLiquidityPercentage']);
  required(curve.lockedVesting, ['totalLockedVestingAmount','numberOfVestingPeriod','cliffUnlockAmount',
    'totalVestingDuration','cliffDurationFromMigrationTime']);
  assertMainnetSupply({ ...input, decimals: curve.token.tokenBaseDecimal });
  if (curve.token.tokenType !== 0 || curve.token.tokenAuthorityOption !== 1 ||
    curve.token.tokenQuoteDecimal !== 8 || curve.token.totalTokenSupply !== 500000000 ||
    curve.migration.migrationOption !== 1) {
    throw new Error('Use immutable original SPL issuance, 500M base tokens, eight WBTC quote decimals and DAMM v2 migration.');
  }
  // Old signed receipts can be replayed for historical registration verification.
  if (!replaySignedPolicy) policyTradingFeeBps(curve);
  const built = buildCurve(curve);
  if (built.tokenSupply?.preMigrationTokenSupply.toString() !== input.solanaAllocation ||
    built.tokenSupply.postMigrationTokenSupply.toString() !== input.solanaAllocation) {
    throw new Error('The full DBC token supply, before and after migration, must equal the Solana allocation.');
  }
  const keys = Object.fromEntries(['payer','config','feeClaimer','leftoverReceiver']
    .map(name => [name, new PublicKey(input[name])]));
  if (keys.payer.equals(keys.config) || !PublicKey.isOnCurve(keys.payer.toBuffer()) ||
    !PublicKey.isOnCurve(keys.config.toBuffer())) {
    throw new Error('Use distinct payer and configuration signer public keys.');
  }
  return { ...built, ...keys, quoteMint: new PublicKey(MAINNET.wbtcMint), transferFeeParameters: null };
}

