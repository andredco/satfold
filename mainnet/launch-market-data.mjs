// Directory prices use the marginal price in the verified Meteora pool.
// Thin pools can have very old last trades even when an indexer's API responds today.
import { POOL_WBTC } from './buy-routes.mjs';
import { EXAMPLE_MINT, EXAMPLE_POOL } from './market-history.mjs';
import { MAINNET_SUPPLY } from './preset.mjs';

const lifetime = 30_000;
const references = new Map();
const listings = new Map();
const identities = new Map();

function number(value) {
  if (
    typeof value !== 'number' &&
    (typeof value !== 'string' || !/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value))
  )
    return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

// Concurrent directory mounts share work. A departing page releases its own
// subscription; the underlying RPC is canceled after the last subscriber leaves.
function cached(cache, key, load, signal, force = false) {
  signal?.throwIfAborted();
  let entry = cache.get(key);
  if (entry?.value && !force && entry.expires > Date.now()) return Promise.resolve(entry.value);
  if (!entry?.pending || entry.controller.signal.aborted) {
    entry = { controller: new AbortController(), users: 0 };
    cache.set(key, entry);
    entry.pending = load(entry.controller.signal)
      .then((value) => {
        entry.value = value;
        entry.expires = Math.min(value?.priceObservedAt ?? Infinity, Date.now()) + lifetime;
        return value;
      })
      .finally(() => {
        entry.pending = null;
        if (!entry.value && cache.get(key) === entry) cache.delete(key);
        if (cache.size > 128) {
          for (const [oldKey, old] of cache) {
            if (!old.pending) cache.delete(oldKey);
            if (cache.size <= 128) break;
          }
        }
      });
  }
  entry.users++;
  return new Promise((resolve, reject) => {
    function release() {
      signal?.removeEventListener('abort', cancel);
      if (--entry.users === 0 && entry.pending) entry.controller.abort();
    }
    function cancel() {
      release();
      reject(signal.reason);
    }
    signal?.addEventListener('abort', cancel, { once: true });
    entry.pending.then(
      (value) => {
        if (!signal?.aborted) {
          release();
          resolve(value);
        }
      },
      (error) => {
        if (!signal?.aborted) {
          release();
          reject(error);
        }
      },
    );
  });
}

async function readJson(url, signal) {
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
  if (!response.ok) throw Error('Market data provider is unavailable.');
  return response.json();
}

export function indexedPoolVolume(body, provider, pool, mint) {
  const sameTokens = (a, b) => (a === mint && b === POOL_WBTC) || (a === POOL_WBTC && b === mint);
  if (provider === 'GeckoTerminal') {
    const row = body?.data,
      rel = row?.relationships;
    if (row?.type !== 'pool' || row.id !== 'solana_' + pool || row.attributes?.address !== pool) return null;
    const token = (key) => {
      const t = rel?.[key]?.data;
      return t?.type === 'token' && typeof t.id === 'string' && t.id.startsWith('solana_')
        ? t.id.slice(7)
        : null;
    };
    if (!sameTokens(token('base_token'), token('quote_token'))) return null;
    return number(row.attributes?.volume_usd?.h24);
  }
  if (provider === 'DEX Screener' && Array.isArray(body?.pairs)) {
    const row = body.pairs.find(
      (p) =>
        p?.chainId === 'solana' &&
        p.pairAddress === pool &&
        sameTokens(p.baseToken?.address, p.quoteToken?.address),
    );
    return number(row?.volume?.h24);
  }
  return null;
}

async function readVolume(pool, mint, signal) {
  const sources = [
    ['GeckoTerminal', 'https://api.geckoterminal.com/api/v2/networks/solana/pools/'],
    ['DEX Screener', 'https://api.dexscreener.com/latest/dex/pairs/solana/'],
  ];
  for (const [provider, endpoint] of sources) {
    try {
      const result = indexedPoolVolume(
        await readJson(endpoint + encodeURIComponent(pool), signal),
        provider,
        pool,
        mint,
      );
      if (result !== null)
        return { volume24hUsd: result, volumeSource: provider, volumeObservedAt: Date.now() };
    } catch {
      signal.throwIfAborted();
    }
  }
  return {};
}

async function wbtcReference(marketSlot, signal) {
  try {
    const quote = await cached(
      references,
      'Jupiter',
      async (shared) => {
        const data = await readJson('https://api.jup.ag/price/v3?ids=' + POOL_WBTC, shared);
        const token = data?.[POOL_WBTC];
        if (token?.decimals !== 8 || !Number.isSafeInteger(token.blockId) || !number(token.usdPrice))
          throw Error('WBTC price unavailable.');
        return { usd: Number(token.usdPrice), slot: token.blockId, source: 'Jupiter WBTC/USD' };
      },
      signal,
    );
    // The reference must be within roughly fifteen minutes of the pool read.
    if (Math.abs(marketSlot - quote.slot) <= 2250) return quote;
  } catch {
    signal.throwIfAborted();
  }
  try {
    const quote = await cached(
      references,
      'CoinGecko',
      async (shared) => {
        const data = await readJson(
          'https://api.coingecko.com/api/v3/simple/price?ids=wrapped-bitcoin&vs_currencies=usd&include_last_updated_at=true',
          shared,
        );
        const token = data?.['wrapped-bitcoin'];
        if (!Number.isSafeInteger(token?.last_updated_at) || !number(token.usd))
          throw Error('WBTC price unavailable.');
        return {
          usd: Number(token.usd),
          observedAt: token.last_updated_at * 1000,
          source: 'CoinGecko global WBTC/USD',
        };
      },
      signal,
    );
    const age = Date.now() - quote.observedAt;
    if (age >= -60_000 && age <= 900_000) return quote;
  } catch {
    signal.throwIfAborted();
  }
  return null;
}

export function marketValuation(priceWbtc, wbtcUsd, supply, decimals) {
  if (
    !number(priceWbtc) ||
    !number(wbtcUsd) ||
    typeof supply !== 'string' ||
    !/^\d+$/.test(supply) ||
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > 18
  )
    return null;
  const priceUsd = Number(priceWbtc) * Number(wbtcUsd);
  const fdvUsd = priceUsd * (Number(supply) / 10 ** decimals);
  return Number.isFinite(fdvUsd) && Number.isFinite(priceUsd) && priceUsd > 0 ? { priceUsd, fdvUsd } : null;
}

async function marketSnapshot(entry, external, signal, suppliedMarket, force) {
  const saved = entry.bondingPrice;
  const age = Date.now() - saved?.observedAt;
  if (
    !suppliedMarket &&
    !external &&
    age >= 0 &&
    age < (force ? 3000 : lifetime) &&
    number(saved.priceWbtc) &&
    Number.isSafeInteger(saved.slot) &&
    saved.slot >= entry.solanaSlot
  ) {
    return {
      marketPool: entry.pool,
      priceWbtc: saved.priceWbtc,
      priceSlot: saved.slot,
      priceObservedAt: saved.observedAt,
      stage: 'bonding',
    };
  }
  let data = suppliedMarket;
  const suppliedAge = Date.now() - data?.priceObservedAt;
  if (!data || !(suppliedAge >= 0 && suppliedAge < lifetime)) {
    const { readSharedMarket } = await import('./meteora.mjs');
    data = await readSharedMarket(entry.pool, entry.mint, { signal });
  }
  if (
    data.pool !== entry.pool ||
    data.baseMint !== entry.mint ||
    data.quoteMint !== POOL_WBTC ||
    data.commitment !== 'finalized' ||
    !Number.isSafeInteger(data.priceSlot) ||
    !Number.isSafeInteger(data.priceObservedAt) ||
    (!external &&
      (data.config !== entry.config ||
        data.configHash !== entry.configHash ||
        data.priceSlot < entry.solanaSlot))
  ) {
    throw Error('Finalized market differs from the launch registration.');
  }
  return {
    marketPool: data.marketPool,
    priceWbtc: number(data.spot),
    priceSlot: data.priceSlot,
    priceObservedAt: data.priceObservedAt,
    stage: data.isMigrated ? 'graduated' : 'bonding',
    supply: data.baseSupply,
    decimals: data.baseDecimals,
  };
}

async function metrics(entry, external, signal, suppliedMarket, force) {
  const market = await marketSnapshot(entry, external, signal, suppliedMarket, force);
  const [priceRead, volumeRead] = await Promise.allSettled([
    wbtcReference(market.priceSlot, signal),
    readVolume(market.marketPool, entry.mint, signal),
  ]);
  const ref = priceRead.status === 'fulfilled' ? priceRead.value : null;
  const volume = volumeRead.status === 'fulfilled' ? volumeRead.value : null;
  const { supply, decimals, ...snapshot } = market;
  const valuation = marketValuation(
    market.priceWbtc,
    ref?.usd,
    external ? supply : entry.cap,
    external ? decimals : entry.decimals,
  );
  return {
    ...snapshot,
    ...volume,
    ...valuation,
    priceSource: valuation ? 'Meteora spot × ' + ref.source : null,
  };
}

export function readDirectoryIdentity(mint, { signal, force = false } = {}) {
  return cached(
    identities,
    mint,
    async (shared) => {
      const { readTokenIdentity } = await import('./token-metadata.mjs');
      return readTokenIdentity(mint, { signal: AbortSignal.any([shared, AbortSignal.timeout(9_000)]) });
    },
    signal,
    force,
  );
}

export async function readLaunchMarketData(entry, { signal, market, identity, force = false } = {}) {
  signal?.throwIfAborted();
  const external = entry?.id === 'example' && entry.mint === EXAMPLE_MINT && entry.pool === EXAMPLE_POOL;
  if (
    !external &&
    (entry?.quoteMint !== POOL_WBTC ||
      entry.cap !== MAINNET_SUPPLY.cap ||
      entry.decimals !== MAINNET_SUPPLY.decimals ||
      !entry.configHash ||
      !entry.config ||
      !entry.pool ||
      !entry.mint)
  )
    throw Error('Expected a verified Satfold launch.');
  const key = [
    entry.pool,
    entry.mint,
    external ? 'external' : entry.configHash,
    market?.priceSlot || 'directory',
  ].join(':');
  const [metadata, prices] = await Promise.allSettled([
    identity === undefined ? readDirectoryIdentity(entry.mint, { signal, force }) : identity,
    cached(
      listings,
      key,
      (shared) =>
        metrics(entry, external, AbortSignal.any([shared, AbortSignal.timeout(22_000)]), market, force),
      signal,
      force,
    ),
  ]);
  signal?.throwIfAborted();
  const token = metadata.status === 'fulfilled' ? metadata.value : null;
  return {
    image: token?.mint === entry.mint ? token.image || null : null,
    priceUsd: null,
    fdvUsd: null,
    volume24hUsd: null,
    marketPool: null,
    stage: null,
    priceWbtc: null,
    priceSlot: null,
    priceObservedAt: null,
    volumeObservedAt: null,
    priceSource: null,
    volumeSource: null,
    ...(prices.status === 'fulfilled' ? prices.value : {}),
    fetchedAt: Date.now(),
  };
}
