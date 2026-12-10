import bs58 from 'bs58';
import { EXAMPLE_MINT } from './market-history.mjs';

export const WRAPPED_SOL = 'So11111111111111111111111111111111111111112';
const NATIVE_SOL = '11111111111111111111111111111111';
const BITCOIN = 20000000000001;
const SOLANA = 1151111081099710;
const quoteLifetime = 60_000;

export const POOL_WBTC = '5XZw2LKTyrfvfiskJ78AMpackRjPcyCif1WhUsPDuVqQ';

export function hasTradeMint(mint) {
  if (typeof mint !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return false;
  return bs58.decode(mint).length === 32 && mint !== WRAPPED_SOL && mint !== NATIVE_SOL;
}

export function buyAccess({ mint, decimals, verified, quoteOnly }) {
  if (quoteOnly === true) return mint === EXAMPLE_MINT && decimals === 8 ? 'preview' : 'closed';
  if (
    mint === EXAMPLE_MINT ||
    !hasTradeMint(mint) ||
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > 18
  )
    return 'closed';
  return verified === true ? 'trade' : 'closed';
}

function parseAmount(input, decimals) {
  const text = String(input).trim();
  if (!/^(?:\d{1,20}(?:\.\d*)?|\.\d+)$/.test(text)) throw Error('Enter a positive amount.');
  const [integer = '0', fraction = ''] = text.split('.');
  if (fraction.length > decimals) throw Error('Use up to ' + decimals + ' decimal places.');
  const amount = BigInt(integer + fraction.padEnd(decimals, '0'));
  if (amount <= 0n || amount > 18446744073709551615n)
    throw Error('Enter a positive amount within the network limit.');
  return amount.toString();
}

function positiveInteger(value) {
  return typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value);
}

async function responseJson(response, provider) {
  if (response.status === 429) throw Error(provider + ' is rate-limiting quotes. Try again shortly.');
  if (!response.ok && ![400, 404, 422].includes(response.status)) {
    throw Error(provider + ' could not check this route. Try again.');
  }
  return response.json();
}

export async function readBuyQuote({ source, mint, decimals, amount, signal }, request = fetch) {
  if (!hasTradeMint(mint) || !Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
    throw Error('This token has no verified Solana mint and decimals.');
  }
  if (source !== 'SOL' && source !== 'BTC') throw Error('Select SOL or native Bitcoin.');
  const isSol = source === 'SOL';
  const raw = parseAmount(amount, isSol ? 9 : 8);
  const readSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(22_000)])
    : AbortSignal.timeout(22_000);
  let output, minimum, provider, path, checkout, quoteId, priceImpact, providerFeeBps, networkUsd;
  let steps = [],
    feeItems = [];
  const reportedAt = new Date().toISOString();
  if (isSol) {
    provider = 'Jupiter';
    const search = new URLSearchParams({ inputMint: WRAPPED_SOL, outputMint: mint, amount: raw });
    const url = 'https://api.jup.ag/swap/v2/order?' + search;
    // Omitting taker requests a price only. Signing happens in the provider's wallet flow.
    const response = await request(url, { signal: readSignal, cache: 'no-store' });
    const quote = await responseJson(response, provider);
    if (!response.ok || quote.error || quote.errorCode || !positiveInteger(quote.outAmount)) {
      throw Error('Jupiter found no SOL route for this mint and amount.');
    }
    if (
      quote.inputMint !== WRAPPED_SOL ||
      quote.outputMint !== mint ||
      quote.inAmount !== raw ||
      quote.swapMode !== 'ExactIn'
    ) {
      throw Error('The quote differs from the requested amount or mint.');
    }
    output = quote.outAmount;
    minimum = quote.otherAmountThreshold;
    path =
      [...new Set((quote.routePlan || []).map((hop) => hop.swapInfo?.label).filter(Boolean))].join(' · ') ||
      quote.router;
    quoteId = quote.requestId;
    // Jupiter V2 priceImpact is in percentage points. priceImpactPct is a ratio.
    if (quote.outUsdValue > 0 && Number.isFinite(quote.priceImpact)) priceImpact = quote.priceImpact;
    providerFeeBps = Number.isInteger(quote.feeBps) ? quote.feeBps : undefined;
    steps = (quote.routePlan || []).map(({ swapInfo: hop }) => ({
      venue: hop?.label,
      pool: hop?.ammKey,
      inputMint: hop?.inputMint,
      outputMint: hop?.outputMint,
    }));
    if (mint !== EXAMPLE_MINT) {
      checkout = new URL('https://jup.ag/swap');
      checkout.search = new URLSearchParams({ sell: WRAPPED_SOL, buy: mint, inAmount: amount.trim() });
    }
  } else {
    provider = 'LI.FI';
    const response = await request('https://li.quest/v1/advanced/routes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: readSignal,
      body: JSON.stringify({
        fromChainId: BITCOIN,
        fromTokenAddress: 'bitcoin',
        fromAmount: raw,
        toChainId: SOLANA,
        toTokenAddress: mint,
      }),
    });
    const result = await responseJson(response, provider);
    if (!response.ok || !result.routes?.length)
      throw Error('No native Bitcoin route is available for this mint and amount.');
    const route = result.routes.find(
      (r) =>
        r.fromChainId === BITCOIN &&
        r.fromToken?.chainId === BITCOIN &&
        r.fromToken.address === 'bitcoin' &&
        r.fromToken.decimals === 8 &&
        r.fromAmount === raw &&
        r.toChainId === SOLANA &&
        r.toToken?.chainId === SOLANA &&
        r.toToken.address === mint &&
        r.toToken.decimals === decimals &&
        positiveInteger(r.toAmount) &&
        r.steps?.length > 0,
    );
    if (!route) throw Error('The quoted routes do not match the requested Bitcoin input and Solana mint.');
    output = route.toAmount;
    minimum = route.toAmountMin;
    path = route.steps
      .map((step) => step.toolDetails?.name || step.tool)
      .filter(Boolean)
      .join(' → ');
    quoteId = route.id;
    steps = route.steps.map((step) => ({
      venue: step.toolDetails?.name || step.tool,
      fromChain: step.action?.fromChainId,
      toChain: step.action?.toChainId,
      inputMint: step.action?.fromToken?.address,
      outputMint: step.action?.toToken?.address,
    }));
    feeItems = route.steps.flatMap((step) =>
      (step.estimate?.feeCosts || [])
        .filter(
          (fee) =>
            /^\d{1,30}$/.test(fee.amount) &&
            Number.isInteger(fee.token?.decimals) &&
            fee.token.decimals >= 0 &&
            fee.token.decimals <= 36 &&
            typeof fee.token.symbol === 'string',
        )
        .map((fee) => ({
          name: fee.name,
          amount: fee.amount,
          decimals: fee.token.decimals,
          symbol: fee.token.symbol,
          included: fee.included,
        })),
    );
    if (typeof route.gasCostUSD === 'string' && /^\d+(\.\d+)?$/.test(route.gasCostUSD))
      networkUsd = route.gasCostUSD;
    if (mint !== EXAMPLE_MINT) {
      checkout = new URL('https://jumper.xyz/');
      checkout.search = new URLSearchParams({
        fromChain: String(BITCOIN),
        fromToken: 'bitcoin',
        fromAmount: amount.trim(),
        toChain: String(SOLANA),
        toToken: mint,
      });
    }
  }
  if (!positiveInteger(minimum) || BigInt(minimum) > BigInt(output))
    throw Error('The provider returned an invalid minimum output.');
  return {
    source,
    quoteId,
    reportedAt,
    priceImpact,
    providerFeeBps,
    networkUsd,
    feeItems,
    steps,
    amount,
    mint,
    output,
    minimum,
    provider,
    path,
    checkout: checkout?.href,
    expiresAt: Date.now() + quoteLifetime,
  };
}
