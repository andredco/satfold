// Offline pool configuration and blockhash for signed examples and SDK constructor tests.
import { createHash } from 'node:crypto';
import BN from 'bn.js';
import { Connection, Keypair, PublicKey } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from '@solana/spl-token';
import {
  DynamicBondingCurveClient,
  DYNAMIC_BONDING_CURVE_PROGRAM_ID,
  getMigrationThresholdPrice,
} from '@meteora-ag/dynamic-bonding-curve-sdk';
import { createOwnerKey } from '../client/crypto-browser.mjs';
import { MAINNET } from '../mainnet/meteora.mjs';
import { configurationParameters } from '../mainnet/configuration.mjs';
const fresh = () => Keypair.generate().publicKey;
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function bank({ mint = fresh(), creator = fresh(), owner = createOwnerKey().owner } = {}) {
  const conn = new Connection('http://127.0.0.1:1', {
      commitment: 'finalized',
      fetch: () => {
        throw Error('The fixture cannot use network RPC.');
      },
    }),
    client = new DynamicBondingCurveClient(conn, 'finalized');
  const configKey = fresh();
  // A deterministic synthetic configuration assembled in the real Anchor account layout.
  const coder = client.program.coder.accounts,
    kind = 'poolConfig';
  const data = Buffer.alloc(coder.size(kind)),
    { layout, discriminator } = coder.accountLayouts.get(kind);
  Buffer.from(discriminator).copy(data);
  const account = coder.decode(kind, data);
  Object.assign(account, {
    quoteMint: new PublicKey(MAINNET.wbtcMint),
    fixedTokenSupplyFlag: 1,
    tokenType: 0,
    tokenUpdateAuthority: 1,
    migrationOption: 1,
    migratedPoolFeeBps: 25,
    migrationFeeOption: 6,
    tokenDecimal: 6,
    creatorTradingFeePercentage: 42,
    poolCreationFee: new BN(1234567),
    preMigrationTokenSupply: new BN('500000000000000'),
    postMigrationTokenSupply: new BN('500000000000000'),
    creatorPermanentLockedLiquidityPercentage: 100,
  });
  const params = configurationParameters(sampleOperatorInput());
  account.sqrtStartPrice = params.sqrtStartPrice;
  for (const [index, segment] of params.curve.entries()) account.curve[index] = segment;
  account.migrationQuoteThreshold = params.migrationQuoteThreshold;
  account.migrationSqrtPrice = getMigrationThresholdPrice(
    params.migrationQuoteThreshold,
    params.sqrtStartPrice,
    params.curve,
  );
  account.poolFees.baseFee.cliffFeeNumerator = new BN(2500000);
  layout.encode(account, data.subarray(8));
  const quoteData = Buffer.alloc(82);
  quoteData[44] = 8;
  quoteData[45] = 1;
  conn.getAccountInfo = async (key) => {
    if (key.equals(configKey)) return { executable: false, owner: DYNAMIC_BONDING_CURVE_PROGRAM_ID, data };
    if (key.toBase58() === MAINNET.wbtcMint)
      return { executable: false, owner: TOKEN_PROGRAM_ID, data: quoteData };
    if (
      key.equals(mint) ||
      key.equals(getAssociatedTokenAddressSync(mint, creator)) ||
      key.equals(getAssociatedTokenAddressSync(new PublicKey(MAINNET.wbtcMint), creator))
    )
      return null;
    throw Error('Unexpected test account: ' + key);
  };
  conn.getEpochInfo = async () => ({ epoch: 100 });
  conn.getLatestBlockhash = async () => ({ blockhash: fresh().toBase58(), lastValidBlockHeight: 1234 });
  return {
    conn,
    client,
    template: {
      config: configKey.toBase58(),
      configHash: digest(data),
      cap: '1000000000000000',
      solanaAllocation: '500000000000000',
      decimals: 6,
    },
    input: {
      creator: creator.toBase58(),
      mint: mint.toBase58(),
      name: 'Test only',
      symbol: 'TEST',
      owner,
      metadataUri: 'https://example.invalid/token.json',
    },
  };
}

export function sampleOperatorInput() {
  return {
    payer: fresh().toBase58(),
    config: fresh().toBase58(),
    feeClaimer: fresh().toBase58(),
    leftoverReceiver: fresh().toBase58(),
    cap: '1000000000000000',
    solanaAllocation: '500000000000000',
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
          feeSchedulerParam: { startingFeeBps: 25, endingFeeBps: 25, numberOfPeriod: 0, totalDuration: 0 },
        },
        dynamicFeeEnabled: false,
        collectFeeMode: 0,
        creatorTradingFeePercentage: 0,
        poolCreationFee: 0,
        enableFirstSwapWithMinFee: false,
      },
      migration: {
        migrationOption: 1,
        migrationFeeOption: 6,
        migratedPoolFee: { poolFeeBps: 25, dynamicFee: 0, collectFeeMode: 0 },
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
      percentageSupplyOnMigration: 20,
      migrationQuoteThreshold: 0.1,
    },
  };
}
