// OHLCV prices are supplied by the public indexer in quote-token units.
// The pool and both mint addresses must agree with the finalized Solana read.
export const EXAMPLE_POOL = 'GkqdcT3tukS2F4jnx66M7TYi6dB8GwBCEtra3RUiYedn';
export const EXAMPLE_MINT = 'F5qkXkjtCSPw4XjE3tHxzz8ytTk55Eyyz4QQ4VvZATKH';
const buckets = new Set(['minute', 'hour', 'day']);

export function parseMarketHistory(payload, market) {
  const base = payload?.meta?.base?.address,
    quote = payload?.meta?.quote?.address;
  if (
    !(
      (base === market.baseMint && quote === market.quoteMint) ||
      (quote === market.baseMint && base === market.quoteMint)
    )
  )
    throw Error('Indexed mints differ from this market.');
  const source = payload?.data?.attributes?.ohlcv_list;
  if (!Array.isArray(source) || source.length > 120) throw Error('Unexpected price history.');
  const seen = new Set();
  const rows = source.map((row) => {
    if (!Array.isArray(row) || row.length < 6) throw Error('Incomplete market candle.');
    const [time, open, high, low, close] = row;
    if (
      !Number.isSafeInteger(time) ||
      time <= 0 ||
      time >= 8640000000000 ||
      seen.has(time) ||
      ![open, high, low, close].every((n) => Number.isFinite(n) && n > 0 && Number.isFinite(1 / n)) ||
      low > Math.min(open, close) ||
      high < Math.max(open, close)
    )
      throw Error('Invalid market candle.');
    seen.add(time);
    return base === market.baseMint
      ? { time, open, high, low, close }
      : { time, open: 1 / open, high: 1 / low, low: 1 / high, close: 1 / close };
  });
  return rows.sort((a, b) => a.time - b.time);
}
export async function readMarketHistory(market, bucket, signal) {
  if (!buckets.has(bucket)) throw Error('Unknown chart interval.');
  const url = new URL(
    'https://api.geckoterminal.com/api/v2/networks/solana/pools/' +
      encodeURIComponent(market.marketPool) +
      '/ohlcv/' +
      bucket,
  );
  url.search = new URLSearchParams({
    currency: 'token',
    token: 'base',
    limit: '120',
    include_empty_intervals: 'false',
  });
  const timeout = AbortSignal.timeout(18000);
  const readSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const res = await fetch(url, { signal: readSignal, referrerPolicy: 'no-referrer' });
  if (res.status === 404) return [];
  if (!res.ok)
    throw Error(
      res.status === 429
        ? 'The market indexer is rate-limiting requests. Try again shortly.'
        : 'The market indexer could not return price history.',
    );
  return parseMarketHistory(await res.json(), market);
}
