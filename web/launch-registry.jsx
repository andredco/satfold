import React, { useEffect, useMemo, useState } from 'react';
import { EXAMPLE_MINT, EXAMPLE_POOL } from '../mainnet/market-history.mjs';
import './launch-directory.css';

const external = { id: 'example', mint: EXAMPLE_MINT, pool: EXAMPLE_POOL, name: 'Satcap', symbol: 'SATCAP' };
const newest = (a, b) => (b.solanaSlot || 0) - (a.solanaSlot || 0) || a.mint.localeCompare(b.mint);
const orders = [
  ['new', 'Newest'],
  ['cap', 'Market cap'],
  ['volume', 'Volume'],
  ['price', 'Highest price'],
  ['name', 'Name A–Z'],
  ['old', 'Oldest first'],
];
const fields = { cap: 'fdvUsd', volume: 'volume24hUsd', price: 'priceUsd' };
const currency = (options) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', ...options });
const exactUsd = currency({ maximumSignificantDigits: 6 });
const shortUsd = currency({ notation: 'compact', maximumSignificantDigits: 3 });
const dateFormat = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
const clockFormat = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const homeLimit = 4;
const marketsPageSize = 12;

function Icon({ kind, size = 17 }) {
  const paths = {
    refresh: (
      <>
        <path d="M4.2 7.5a6.5 6.5 0 1 1-.7 5.9" />
        <path d="M4 3.7v4.2h4.3" />
      </>
    ),
    search: (
      <>
        <circle cx="8.6" cy="8.6" r="5.5" />
        <path d="m13 13 4.6 4.6" />
      </>
    ),
    next: <path d="m8 5 5 5-5 5" />,
    arrow: <path d="M4 15.5 15.3 4.2M5.3 4.2h10v10" />,
    down: <path d="m5 8 5 5 5-5" />,
    layers: (
      <>
        <path d="m2.6 6.2 7.4-4 7.4 4-7.4 4z" />
        <path d="m2.6 10.2 7.4 4 7.4-4M2.6 14.2l7.4 4 7.4-4" />
      </>
    ),
  };
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.55"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {paths[kind]}
    </svg>
  );
}

function useLaunchDirectory() {
  const [request, setRequest] = useState({ force: false });
  const [directory, setDirectory] = useState({ entries: [], checking: true, pending: 0 });
  const [data, setData] = useState({});
  const refresh = () => setRequest({ force: true });

  useEffect(() => {
    let disposed = false,
      unsubscribe;
    import('../mainnet/registry.mjs')
      .then((api) => {
        if (!disposed) unsubscribe = api.subscribeRegistry(() => setRequest({ force: false }));
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController(),
      { signal } = controller;
    const byMint = new Map(),
      queue = [];
    let active = 0;
    let marketModule;
    function hydrate() {
      while (!signal.aborted && active < 3 && queue.length) {
        const entry = queue.shift();
        active++;
        marketModule ??= import('../mainnet/launch-market-data.mjs');
        marketModule
          .then((api) => {
            const options = { signal, force: request.force };
            const identity = api.readDirectoryIdentity(entry.mint, options);
            identity
              .then((token) => {
                if (!signal.aborted && token?.mint === entry.mint && token.image) {
                  setData((current) => ({ ...current, [entry.mint]: { image: token.image, pending: true } }));
                }
              })
              .catch(() => {});
            return api.readLaunchMarketData(entry, { ...options, identity });
          })
          .catch(() => null)
          .then((quote) => {
            if (!signal.aborted) setData((current) => ({ ...current, [entry.mint]: quote || {} }));
          })
          .finally(() => {
            active--;
            hydrate();
          });
      }
    }
    async function read() {
      setData({});
      setDirectory({ entries: [], checking: true, pending: 0 });
      const { listVerifiedLaunches } = await import('../mainnet/registry.mjs');
      let page = 0,
        pending = 0,
        sourceUnavailable = false,
        partial = false;
      const visited = new Set();
      while (page != null) {
        if (visited.has(page)) throw Error('The launch directory changed during loading. Refresh to retry.');
        visited.add(page);
        const part = await listVerifiedLaunches({
          signal,
          page,
          pageSize: 8,
          directoryCache: !request.force,
        });
        signal.throwIfAborted();
        pending += part.pending || 0;
        sourceUnavailable ||= part.sourceUnavailable;
        partial ||= part.partial && part.nextPage == null;
        for (const entry of part.launches) {
          if (byMint.has(entry.mint)) continue;
          byMint.set(entry.mint, entry);
          queue.push(entry);
        }
        page = part.nextPage;
        setDirectory({
          entries: [...byMint.values()],
          checking: page != null,
          pending,
          sourceUnavailable,
          partial,
        });
        hydrate();
      }
      if (!byMint.size) {
        queue.push(external);
        hydrate();
      }
    }
    read().catch((error) => {
      if (!signal.aborted) {
        setDirectory((current) => ({ ...current, checking: false, error: error.message }));
        if (!byMint.size) {
          queue.push(external);
          hydrate();
        }
      }
    });
    return () => controller.abort();
  }, [request]);
  return { directory, data, refresh };
}

function usdValue(value, price) {
  if (!Number.isFinite(value)) return '—';
  if (value > 0 && value < 0.000000001) return '$' + value.toExponential(2);
  return (price || value < 1000 ? exactUsd : shortUsd).format(value);
}

function ranked(entries, data, sort, term) {
  const query = term.trim().toLowerCase().replace(/^\$/, '');
  return entries
    .filter(
      (entry) =>
        !query || [entry.name, entry.symbol, entry.mint].some((v) => v.toLowerCase().includes(query)),
    )
    .sort((a, b) => {
      if (sort === 'name') return a.name.localeCompare(b.name) || newest(a, b);
      if (sort === 'old') return -newest(a, b);
      const field = fields[sort];
      if (field) {
        const av = data[a.mint]?.[field],
          bv = data[b.mint]?.[field];
        if (Number.isFinite(av) !== Number.isFinite(bv)) return Number.isFinite(av) ? -1 : 1;
        if (Number.isFinite(av) && av !== bv) return bv - av;
      }
      return newest(a, b);
    });
}

function Artwork({ image, symbol }) {
  const [broken, setBroken] = useState('');
  const [loaded, setLoaded] = useState('');
  return (
    <span className="ld-art">
      <span aria-hidden="true">{symbol.slice(0, 2)}</span>
      {image && broken !== image && (
        <img
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          src={image}
          data-loaded={loaded === image}
          onLoad={() => setLoaded(image)}
          alt=""
          onError={() => setBroken(image)}
        />
      )}
    </span>
  );
}

function Value({ title, value, price, source, loading }) {
  const hint = Number.isFinite(value)
    ? exactUsd.format(value) + (source ? ' · ' + source : '')
    : 'Data unavailable';
  return (
    <div className="ld-value" data-column={title}>
      <dt>{title}</dt>
      <dd>
        {loading ? (
          <span className="ld-skeleton" aria-label={'Loading ' + title} />
        ) : (
          <span title={hint} aria-label={title + ' · ' + hint}>
            {usdValue(value, price)}
          </span>
        )}
      </dd>
    </div>
  );
}

function MarketCard({ entry, quote, expanded, preview }) {
  const stage =
    quote?.stage === 'graduated' ? 'DAMM v2' : quote?.stage === 'bonding' ? 'Bonding curve' : 'WBTC pair';
  const launched =
    Number.isFinite(entry.launchTime) && entry.launchTime > 0 ? new Date(entry.launchTime * 1000) : null;
  return (
    <article className="ld-listing" data-preview={preview || undefined}>
      <div className="ld-cover">
        <Artwork image={quote?.image} symbol={entry.symbol} />
        {preview && <span className="ld-preview-label">External market</span>}
        <span className="ld-cover-arrow" aria-hidden="true">
          <Icon kind="arrow" size={14} />
        </span>
      </div>
      <div className="ld-body">
        <h3 className="ld-title">
          <a
            href={'#/token/' + encodeURIComponent(entry.id)}
            className="ld-identity"
            aria-label={'Open ' + entry.name + ' (' + entry.symbol + ') market'}
          >
            <strong title={entry.name}>{entry.name}</strong>
          </a>
          <span className="ld-symbol" title={entry.symbol}>
            ${entry.symbol.replace(/^\$/, '')}
          </span>
        </h3>
        <dl className="ld-metrics">
          <Value
            title="Market cap (FDV)"
            value={quote?.fdvUsd}
            source={quote?.priceSource}
            loading={!quote || quote.pending}
          />
          <Value
            title="Price"
            value={quote?.priceUsd}
            source={quote?.priceSource}
            price
            loading={!quote || quote.pending}
          />
          <Value
            title="24h volume"
            value={quote?.volume24hUsd}
            source={quote?.volumeSource}
            loading={!quote || quote.pending}
          />
        </dl>
        <div className="ld-rail">
          {expanded && (
            <span className="ld-stage">
              <i data-stage={quote?.stage} />
              {stage}
            </span>
          )}
          {preview ? (
            <span className="ld-origin">Independent Meteora pool</span>
          ) : (
            <a
              className="ld-proof"
              href={'#/terminal/' + encodeURIComponent(entry.id)}
              aria-label={'View Bitcoin inscription for ' + entry.name}
              title={
                entry.bitcoinHeight
                  ? 'Bitcoin block ' + entry.bitcoinHeight.toLocaleString('en-US')
                  : 'Open Bitcoin inscription'
              }
            >
              <span aria-hidden="true">₿</span> Bitcoin proof <Icon kind="next" size={12} />
            </a>
          )}
          {expanded && launched && (
            <time dateTime={launched.toISOString()}>{dateFormat.format(launched)}</time>
          )}
        </div>
      </div>
    </article>
  );
}

function SortControl({ sort, change }) {
  const more = orders.slice(3);
  const isOther = more.some(([key]) => key === sort);
  return (
    <div className="ld-sort" role="group" aria-label="Sort tokens">
      {orders.slice(0, 3).map(([key, label]) => (
        <button key={key} type="button" aria-pressed={sort === key} onClick={() => change(key)}>
          {label}
        </button>
      ))}
      <label className={'ld-other' + (isOther ? ' ld-selected' : '')}>
        <span aria-hidden="true">{isOther ? more.find(([key]) => key === sort)[1] : 'More'}</span>
        <Icon kind="down" size={12} />
        <select
          aria-label="More sorting options"
          value={isOther ? sort : ''}
          onChange={(e) => change(e.target.value)}
        >
          <option value="" disabled>
            More sorts
          </option>
          {more.map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

export function LaunchRegistry({ expanded = false }) {
  const { directory, data, refresh } = useLaunchDirectory();
  const [sort, setSort] = useState('new'),
    [term, setTerm] = useState(''),
    [page, setPage] = useState(0);
  const items = useMemo(
    () => ranked(directory.entries, data, sort, term),
    [directory.entries, data, sort, term],
  );
  const total = directory.entries.length;
  const currentPage = Math.max(0, Math.min(page, Math.ceil(items.length / marketsPageSize) - 1));
  const start = expanded ? currentPage * marketsPageSize : 0;
  const displayed = items.slice(start, start + (expanded ? marketsPageSize : homeLimit));
  const empty = !total && !directory.checking,
    preview = empty && !term.trim();
  const partial = !!(
    directory.error ||
    directory.sourceUnavailable ||
    directory.partial ||
    directory.pending
  );
  const hydrating = directory.entries.some((row) => !data[row.mint] || data[row.mint].pending);
  const fetchedAt = Object.values(data).reduce((time, row) => Math.max(time, row?.fetchedAt || 0), 0);
  const titleId = expanded ? 'markets-title' : 'launched-title';
  const title = expanded ? (
    <h1 id={titleId}>Markets</h1>
  ) : (
    <h2 id={titleId} tabIndex="-1">
      Launched tokens
    </h2>
  );
  const shownCount =
    (total && partial ? 'At least ' : '') +
    total.toLocaleString('en-US') +
    (total === 1 ? ' token' : ' tokens');

  return (
    <section
      className={'ld-directory ' + (expanded ? 'ld-full' : 'sf-directory ld-home')}
      aria-labelledby={titleId}
    >
      <header className="ld-head">
        <div>
          {title}
          <p>
            {expanded
              ? 'Browse every verified Satfold launch and its WBTC market.'
              : 'Explore Bitcoin-inscribed tokens and their WBTC markets.'}
          </p>
        </div>
        <a className="ld-secondary-link" href={expanded ? '#/markets/inspect' : '#/markets'}>
          {expanded ? 'Inspect a pool' : 'View all markets'}
          <Icon kind="next" size={15} />
        </a>
      </header>
      <div className="ld-controls">
        <SortControl
          sort={sort}
          change={(value) => {
            setSort(value);
            setPage(0);
          }}
        />
        <div className="ld-control-end">
          <label className="ld-search">
            <Icon kind="search" />
            <input
              type="search"
              aria-label="Search tokens by name, ticker or mint"
              placeholder="Search name, ticker or mint"
              value={term}
              onChange={(event) => {
                setTerm(event.target.value);
                setPage(0);
              }}
            />
          </label>
          <button
            type="button"
            className="ld-refresh"
            title="Refresh launches and market data"
            aria-label="Refresh launches and market data"
            disabled={directory.checking}
            onClick={refresh}
          >
            <Icon kind="refresh" />
          </button>
        </div>
      </div>
      <div className="ld-count" role="status">
        {directory.checking ? 'Reading launches…' : !total && partial ? 'Directory incomplete' : shownCount}
      </div>
      {displayed.length > 0 && (
        <div className="ld-grid" aria-label="Satfold launches">
          {displayed.map((entry) => (
            <MarketCard key={entry.mint} entry={entry} quote={data[entry.mint]} expanded={expanded} />
          ))}
        </div>
      )}
      {!displayed.length && (
        <div className={preview ? 'ld-empty ld-grid' : 'ld-empty'}>
          <div className="ld-status" role="status">
            <span className="ld-status-icon" aria-hidden="true">
              <Icon kind={term ? 'search' : 'layers'} size={21} />
            </span>
            <div>
              <strong>
                {directory.checking
                  ? 'Checking launch records…'
                  : term.trim()
                    ? 'No launches match your search.'
                    : partial
                      ? 'Some launch records are unavailable.'
                      : 'The first launch starts here.'}
              </strong>
              {term.trim() ? (
                <button
                  type="button"
                  onClick={() => {
                    setTerm('');
                    setPage(0);
                  }}
                >
                  Clear search
                </button>
              ) : (
                <p>
                  {directory.checking
                    ? 'Reading confirmations from Bitcoin and Solana.'
                    : partial
                      ? 'Refresh to check the latest verified launches.'
                      : 'Each token appears here once its Bitcoin inscription and Solana market are confirmed.'}
                </p>
              )}
              {preview && !partial && (
                <a className="ld-launch" href="#/mainnet">
                  Launch a token <Icon kind="next" size={14} />
                </a>
              )}
            </div>
          </div>
          {preview && (
            <div className="ld-example" aria-label="External market preview">
              <MarketCard entry={external} quote={data[external.mint]} expanded={expanded} preview />
            </div>
          )}
        </div>
      )}
      <div className="ld-result-foot">
        <div className="ld-coverage" role="status">
          {expanded && total > 0 && (
            <span>
              {items.length
                ? start + 1 + '–' + (start + displayed.length) + ' of ' + items.length
                : '0 results'}
              {term.trim() ? ' matches' : ' tokens'}
            </span>
          )}
          {directory.checking && total > 0 && <span>Checking more launches…</span>}
          {directory.pending > 0 && <span>{directory.pending} awaiting verification</span>}
          {directory.sourceUnavailable && <span>Shared directory unavailable</span>}
          {directory.error && <span>{directory.error}</span>}
          {hydrating || (preview && (!data[external.mint] || data[external.mint].pending)) ? (
            <span>Updating market data…</span>
          ) : fetchedAt > 0 ? (
            <span>Checked {clockFormat.format(fetchedAt)}</span>
          ) : null}
        </div>
        {expanded && items.length > marketsPageSize && (
          <div className="ld-pages" aria-label="Market directory pages">
            <button type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>
              Previous
            </button>
            <span>
              {currentPage + 1} / {Math.ceil(items.length / marketsPageSize)}
            </span>
            <button
              type="button"
              disabled={start + marketsPageSize >= items.length}
              onClick={() => setPage(currentPage + 1)}
            >
              Next
            </button>
          </div>
        )}
      </div>
      <p className="ld-metric-note">
        Market cap (FDV) = token price × full supply. Volume counts trades in this pool over 24 hours.
      </p>
      <details className="ld-method">
        <summary>Market data sources</summary>
        <p>
          Price comes from the finalized Meteora pool, converted to USD using a recent WBTC quote from Jupiter
          or CoinGecko. A Satfold launch uses its full one-billion-token supply for FDV. The external preview
          uses its own SPL supply. GeckoTerminal or DEX Screener supplies the volume for the displayed pool. A
          dash means the figure is unavailable.
        </p>
        <a href="#/docs/launch">How the shared supply works</a>
      </details>
    </section>
  );
}
