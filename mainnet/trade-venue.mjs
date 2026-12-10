import BN from 'bn.js';
import { PublicKey, SYSVAR_CLOCK_PUBKEY } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { DynamicBondingCurveClient, SwapMode } from '@meteora-ag/dynamic-bonding-curve-sdk';
import { MAINNET, mainnetConnection, readBondingQuote, readSharedMarket } from './meteora.mjs';
import { checkPoolQuote } from './pool-trade.mjs';

function poolPriceChange(market, quote, sell) {
  const tokenAmount = Number(sell ? quote.amountIn : quote.amountOut) / 10 ** market.baseDecimals;
  const wbtcAmount = Number(sell ? quote.amountOut : quote.amountIn) / 1e8;
  const effective = wbtcAmount / tokenAmount;
  const pct = (sell ? 1 - effective / market.spot : effective / market.spot - 1) * 100;
  return Number.isFinite(pct) ? pct : null;
}

export async function tradeVenue(entry, sell, signal) {
  const market = await readSharedMarket(entry.pool, entry.mint, { signal });
  if (
    market.config !== entry.config ||
    market.configHash !== entry.configHash ||
    market.baseDecimals !== entry.decimals ||
    market.tokenType !== 0
  )
    throw Error('Pool, mint or configuration differs from the registered launch.');
  const conn = await mainnetConnection(MAINNET.rpc, signal);
  if (!market.isMigrated) {
    const dbc = new DynamicBondingCurveClient(conn, 'confirmed');
    return {
      pool: market.pool,
      name: 'Meteora DBC',
      async quote(raw) {
        let q;
        try {
          q = await readBondingQuote(entry.pool, raw, { sell, signal });
        } catch (e) {
          if (sell && /liquidity|reserve|fill|underflow|amount is zero/i.test(e.message))
            throw Error('Available WBTC liquidity cannot fill this sell. Try a different amount.');
          throw e;
        }
        checkPoolQuote(entry, q);
        return { ...q, marketPool: market.pool, priceChangePct: poolPriceChange(market, q, sell) };
      },
      async swap(payer, q) {
        return dbc.pool.swap2({
          owner: payer,
          pool: new PublicKey(market.pool),
          swapBaseForQuote: sell,
          referralTokenAccount: null,
          swapMode: SwapMode.ExactIn,
          amountIn: new BN(q.amountIn),
          minimumAmountOut: new BN(q.minimumAmountOut),
        });
      },
    };
  }
  const {
    CpAmm,
    SwapMode: Mode,
    CP_AMM_PROGRAM_ID,
    getTokenProgram,
    getFeeMode,
    TradeDirection,
  } = await import('@meteora-ag/cp-amm-sdk');
  const cp = new CpAmm(conn),
    pool = new PublicKey(market.marketPool);
  const {
    context,
    value: [account, clock],
  } = await conn.getMultipleAccountsInfoAndContext([pool, SYSVAR_CLOCK_PUBKEY], {
    commitment: 'finalized',
    minContextSlot: market.priceSlot,
  });
  if (!account || account.executable || !account.owner.equals(CP_AMM_PROGRAM_ID) || clock?.data.length !== 40)
    throw Error('Graduated pool or finalized clock unavailable.');
  const s = cp._program.coder.accounts.decode('pool', account.data);
  const currentPoint = new BN(
    (s.activationType === 0 ? clock.data.readBigUInt64LE(0) : clock.data.readBigInt64LE(32)).toString(),
  );
  const base = new PublicKey(entry.mint),
    wbtc = new PublicKey(MAINNET.wbtcMint);
  const baseIsA = s.tokenAMint.equals(base);
  if (
    !(baseIsA ? s.tokenBMint.equals(wbtc) : s.tokenBMint.equals(base) && s.tokenAMint.equals(wbtc)) ||
    !getTokenProgram(s.tokenAFlag).equals(TOKEN_PROGRAM_ID) ||
    !getTokenProgram(s.tokenBFlag).equals(TOKEN_PROGRAM_ID)
  )
    throw Error('The graduated pool returned unexpected token accounts.');
  const inputTokenMint = sell ? base : wbtc,
    outputTokenMint = sell ? wbtc : base;
  const direction = inputTokenMint.equals(s.tokenAMint) ? TradeDirection.AtoB : TradeDirection.BtoA;
  const feeMint = getFeeMode(s.collectFeeMode, direction, false).feesOnTokenA ? s.tokenAMint : s.tokenBMint;
  return {
    pool: market.marketPool,
    name: 'Meteora DAMM v2',
    async quote(raw) {
      const q = cp.getQuote2({
        inputTokenMint,
        poolState: s,
        currentPoint,
        amountIn: new BN(raw),
        slippage: 50,
        swapMode: Mode.ExactIn,
        tokenADecimal: baseIsA ? entry.decimals : 8,
        tokenBDecimal: baseIsA ? 8 : entry.decimals,
        hasReferral: false,
      });
      if (!q.amountLeft.isZero() || !q.includedFeeInputAmount.eq(new BN(raw)) || !q.minimumAmountOut)
        throw Error('The graduated pool cannot fill the requested trade.');
      const normalized = {
        pool: entry.pool,
        marketPool: market.marketPool,
        quoteDecimals: 8,
        slot: context.slot,
        baseMint: entry.mint,
        quoteMint: MAINNET.wbtcMint,
        config: market.config,
        configHash: market.configHash,
        baseDecimals: market.baseDecimals,
        amountIn: raw,
        amountOut: q.outputAmount.toString(),
        minimumAmountOut: q.minimumAmountOut.toString(),
        feeAmount: q.claimingFee.add(q.compoundingFee).add(q.protocolFee).add(q.referralFee).toString(),
        feeMint: feeMint.toBase58(),
      };
      checkPoolQuote(entry, normalized);
      return { ...normalized, priceChangePct: poolPriceChange(market, normalized, sell) };
    },
    async swap(payer, q) {
      return cp.swap2({
        payer,
        pool,
        inputTokenMint,
        outputTokenMint,
        tokenAMint: s.tokenAMint,
        tokenBMint: s.tokenBMint,
        tokenAVault: s.tokenAVault,
        tokenBVault: s.tokenBVault,
        tokenAProgram: TOKEN_PROGRAM_ID,
        tokenBProgram: TOKEN_PROGRAM_ID,
        referralTokenAccount: null,
        poolState: s,
        swapMode: Mode.ExactIn,
        amountIn: new BN(q.amountIn),
        minimumAmountOut: new BN(q.minimumAmountOut),
      });
    },
  };
}
