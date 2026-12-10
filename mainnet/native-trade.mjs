import { PublicKey } from '@solana/web3.js';
import { getAssociatedTokenAddressSync as ata } from '@solana/spl-token';
import { tradeVenue } from './trade-venue.mjs';
import { getVerifiedLaunch } from './registry.mjs';
import { getMainnetTemplateByConfig } from './template.mjs';
import { checkPoolQuote } from './pool-trade.mjs';
import {
  buildSolConversion,
  reviewSolanaPlan,
  signReviewedPlan,
  submitSolConversion,
  checkSolConversion,
  amountUnits,
} from './sol-conversion.mjs';
import { WRAPPED_SOL, POOL_WBTC } from './buy-routes.mjs';

const approved = new WeakSet();
const fail = (m) => {
  throw Error(m);
};
const check = (v, m) => {
  if (!v) fail(m);
};
export async function indicativeTrade({ entry, direction, amount, signal }) {
  const buy = direction === 'buy';
  check(buy || direction === 'sell', 'Choose a trade direction.');
  const inputRaw = amountUnits(amount, buy ? 9 : entry.decimals);
  const venue = await tradeVenue(entry, !buy, signal),
    poolQuote = venue.quote;
  const conversion = async (raw) => {
    const query = new URLSearchParams({
      inputMint: buy ? WRAPPED_SOL : POOL_WBTC,
      outputMint: buy ? POOL_WBTC : WRAPPED_SOL,
      amount: raw,
      slippageBps: '50',
    });
    const res = await fetch('https://api.jup.ag/swap/v2/order?' + query, {
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(16000)]) : AbortSignal.timeout(16000),
      cache: 'no-store',
    });
    check(
      res.ok,
      res.status === 429 ? 'Jupiter is busy. Retry the quote shortly.' : 'Conversion quote unavailable.',
    );
    const q = await res.json();
    check(
      q.inputMint === query.get('inputMint') &&
        q.outputMint === query.get('outputMint') &&
        q.inAmount === raw &&
        q.swapMode === 'ExactIn' &&
        /^[1-9]\d{0,19}$/.test(q.outAmount) &&
        /^[1-9]\d{0,19}$/.test(q.otherAmountThreshold) &&
        BigInt(q.otherAmountThreshold) <= BigInt(q.outAmount),
      'No matching SOL/WBTC conversion for this amount.',
    );
    return q;
  };
  const first = buy ? await conversion(inputRaw) : await poolQuote(inputRaw);
  const wbtcRaw = first.otherAmountThreshold || first.minimumAmountOut;
  const second = buy ? await poolQuote(wbtcRaw) : await conversion(wbtcRaw);
  const fees = buy ? second : first;
  return {
    direction,
    inputRaw,
    wbtcRaw,
    venue: venue.name,
    marketPool: venue.pool,
    poolPriceChangePct: fees.priceChangePct,
    curveFeeRaw: fees.feeAmount,
    curveFeeMint: fees.feeMint,
    quotedOutRaw: second.amountOut || second.outAmount,
    minimumOutRaw: second.minimumAmountOut || second.otherAmountThreshold,
    created: Date.now(),
  };
}

// Both instructions commit in one Solana transaction. Exact-in legs use the
// preceding leg's guaranteed minimum; surplus WBTC stays in the owner's ATA.
export async function simulateNativeTrade({ entry, direction, amount, owner, signal, maxAccounts = 24 }) {
  const buy = direction === 'buy';
  check(buy || direction === 'sell', 'Unknown direction.');
  const inputRaw = amountUnits(amount, buy ? 9 : entry.decimals),
    payer = new PublicKey(owner);
  const venue = await tradeVenue(entry, !buy, signal);
  let conversion, poolQuote;
  if (buy) {
    conversion = await buildSolConversion({ direction, amountRaw: inputRaw, owner, signal, maxAccounts });
    poolQuote = await venue.quote(conversion.minimumOutRaw);
  } else {
    poolQuote = await venue.quote(inputRaw);
    checkPoolQuote(entry, poolQuote);
    conversion = await buildSolConversion({
      direction,
      amountRaw: poolQuote.minimumAmountOut,
      owner,
      signal,
      maxAccounts,
    });
  }
  checkPoolQuote(entry, poolQuote);
  const dbc = await venue.swap(payer, poolQuote);
  const mintAta = ata(new PublicKey(entry.mint), payer).toBase58(),
    wbtcAta = ata(new PublicKey(POOL_WBTC), payer).toBase58();
  const minimumOutRaw = buy ? poolQuote.minimumAmountOut : conversion.minimumOutRaw;
  const instructions = buy
    ? [...conversion.instructions, ...dbc.instructions]
    : [...dbc.instructions, ...conversion.instructions];
  return reviewSolanaPlan({
    owner,
    signal,
    instructions,
    lookupTables: conversion.lookupTables,
    rentAccounts: [...conversion.rentAccounts, mintAta],
    details: {
      kind: 'pool-trade',
      venue: venue.name,
      marketPool: venue.pool,
      direction,
      mint: entry.mint,
      pool: entry.pool,
      config: entry.config,
      configHash: entry.configHash,
      inputRaw,
      minimumOutRaw,
      quotedOutRaw: buy ? poolQuote.amountOut : conversion.quotedOutRaw,
      route: conversion.route,
      poolPriceChangePct: poolQuote.priceChangePct,
      curveFeeRaw: poolQuote.feeAmount,
      curveFeeMint: poolQuote.feeMint,
      wbtcRaw: buy ? poolQuote.amountIn : conversion.inputRaw,
    },
    checkDeltas: ({ deltas, netSol }) => {
      const spent = buy ? -netSol : -deltas[mintAta],
        received = buy ? deltas[mintAta] : netSol;
      check(
        spent === BigInt(inputRaw) && received >= BigInt(minimumOutRaw) && deltas[wbtcAta] >= 0n,
        'Atomic trade did not deliver the reviewed wallet amounts.',
      );
      return { receivedRaw: String(received), spentRaw: String(spent), wbtcSurplus: String(deltas[wbtcAta]) };
    },
  });
}
export async function simulateCompactTrade(args) {
  for (const maxAccounts of [28, 18, 12]) {
    try {
      return await simulateNativeTrade({ ...args, maxAccounts });
    } catch (error) {
      if (maxAccounts === 12 || !error.message.includes('transaction size')) throw error;
    }
  }
}
export async function reviewNativeTrade({ id, ...args }) {
  const entry = await getVerifiedLaunch(id, { signal: args.signal });
  check(getMainnetTemplateByConfig(entry.config, entry.configHash), 'This launch configuration is inactive.');
  const review = await simulateCompactTrade({ ...args, entry });
  approved.add(review);
  return review;
}
export async function executeNativeTrade(r, wallet, onSigned) {
  check(
    approved.delete(r) && getMainnetTemplateByConfig(r.config, r.configHash),
    'Review this verified market again before signing.',
  );
  return signReviewedPlan(r, wallet, onSigned);
}
export const retryNativeTrade = submitSolConversion,
  checkNativeTrade = checkSolConversion;
