import { DeliveryTrade } from './bitcoin-market.jsx';
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useLookup, Fields, Export, decimal } from './proof-controls.jsx';
import { SharedChart } from './shared-chart.jsx';
import { BuyRoutes } from './buy-routes.jsx';
import { ChainSupply, bitcoinLinks } from './chain-supply.jsx';
import { getMainnetTemplates, getMainnetTemplateByConfig } from '../mainnet/template.mjs';
import { EXAMPLE_POOL, EXAMPLE_MINT } from '../mainnet/market-history.mjs';
import { readDirectoryIdentity, readLaunchMarketData } from '../mainnet/launch-market-data.mjs';
import './token-room.css';

function subscribe(fn) {
  window.addEventListener('storage', fn);
  window.addEventListener('kilnmark:template', fn);
  return () => {
    window.removeEventListener('storage', fn);
    window.removeEventListener('kilnmark:template', fn);
  };
}
const currentPins = () =>
  getMainnetTemplates()
    .map((p) => p.config + '/' + p.configHash)
    .sort()
    .join('|');
const short = (text) => text.slice(0, 6) + '…' + text.slice(-5);
const solAddress = (key) => 'https://explorer.solana.com/address/' + key;
function AccountLink({ addr }) {
  return (
    <a href={solAddress(addr)} target="_blank" rel="noreferrer" title={addr}>
      {short(addr)} ↗
    </a>
  );
}
function TokenIdentity({ entry, example, meta }) {
  const [imageFailed, setImageFailed] = useState(false),
    [imageLoaded, setImageLoaded] = useState(false),
    [copy, setCopy] = useState('');
  const bitcoin = bitcoinLinks(entry.inscriptionId);
  async function copyMint() {
    try {
      await navigator.clipboard.writeText(entry.mint);
      setCopy('Mint copied');
    } catch {
      setCopy(entry.mint);
    }
  }
  return (
    <header className="sf-identity">
      <div className="sf-avatar">
        {!imageLoaded && <b aria-hidden="true">{entry.symbol.slice(0, 2)}</b>}
        {meta?.image && !imageFailed && (
          <img
            src={meta.image}
            alt={entry.name + ' artwork'}
            referrerPolicy="no-referrer"
            onLoad={() => setImageLoaded(true)}
            onError={() => setImageFailed(true)}
            style={{ opacity: imageLoaded ? 1 : 0 }}
          />
        )}
      </div>
      <div className="sf-title">
        <div className="sf-token-network">
          <i />
          {example ? 'External market preview · Solana mainnet' : 'Satfold launch · Bitcoin + Solana mainnet'}
        </div>
        <h1>
          {entry.name} <small>{entry.symbol} / WBTC</small>
        </h1>
        <div className="sf-identity-links">
          <button type="button" onClick={copyMint} title={entry.mint}>
            Copy mint <span>{short(entry.mint)}</span>
          </button>
          {meta?.website && (
            <a href={meta.website} target="_blank" rel="noreferrer">
              Website ↗
            </a>
          )}
          {meta?.metadataAccount && (
            <a href={solAddress(meta.metadataAccount)} target="_blank" rel="noreferrer">
              Metadata ↗
            </a>
          )}
          <span role="status">{copy}</span>
        </div>
        {meta?.description && <p className="sf-description">{meta.description}</p>}
      </div>
      <div className="sf-identity-receipts">
        {bitcoin && (
          <a className="sf-open-btc" href={bitcoin.inscription} target="_blank" rel="noreferrer">
            <span aria-hidden="true">₿</span> View on Bitcoin <span aria-hidden="true">↗</span>
          </a>
        )}
        <a className="sf-open-sol" href={solAddress(entry.mint)} target="_blank" rel="noreferrer">
          View on Solana <span aria-hidden="true">↗</span>
        </a>
      </div>
    </header>
  );
}
const priceUsd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumSignificantDigits: 5,
});
const totalsUsd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  notation: 'compact',
  maximumFractionDigits: 2,
});
const fullUsd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 2,
});

function MarketFacts({ market, entry, example, metrics }) {
  const info = metrics.value;
  const combined = example
    ? Number(decimal(market.baseSupply, market.baseDecimals))
    : Number(decimal(entry.cap, entry.decimals));
  const units = new Intl.NumberFormat('en-US', { notation: 'compact' }).format(combined);
  const fee = market.feeBps == null ? 'Variable' : market.feeBps / 100 + '%';
  const stats = [
    ['Price · USD', info?.priceUsd, priceUsd, 'Per token in this market', info?.priceSource],
    [
      'Market cap · FDV',
      info?.fdvUsd,
      totalsUsd,
      'Price × ' + units + (example ? ' SPL supply' : ' combined supply'),
      info?.priceSource,
    ],
    ['24h pool volume', info?.volume24hUsd, totalsUsd, 'Value traded in this pool', info?.volumeSource],
  ];
  return (
    <div className="sf-token-facts">
      {stats.map(([label, value, formatter, caption, source]) => {
        const available = Number.isFinite(value);
        return (
          <div key={label}>
            <small>{label}</small>
            <strong
              title={
                available
                  ? (formatter === priceUsd ? priceUsd : fullUsd).format(value) +
                    (source ? ' · ' + source : '')
                  : undefined
              }
            >
              {available ? formatter.format(value) : '—'}
            </strong>
            <span>
              {available
                ? caption
                : metrics.busy || (!info && !metrics.error)
                  ? 'Reading market data…'
                  : 'Data unavailable'}
            </span>
          </div>
        );
      })}
      <div>
        <small>Pool trading fee</small>
        <strong>{fee}</strong>
        <span>{market.isMigrated ? 'DAMM v2 pool' : 'Meteora bonding curve'}</span>
      </div>
    </div>
  );
}
function PoolMechanics({ entry, market, example }) {
  const a = market.accounting;
  return (
    <section className="sf-token-section">
      <h2>Pool mechanics</h2>
      <p>
        {example
          ? 'This external token trades against WBTC on Solana. Satfold can verify its Solana market. No Satfold Bitcoin registration is available for this example.'
          : 'The pool holds the Solana side of this launch. These live figures track trading on Solana.'}
      </p>
      <dl className="sf-info-rows">
        <div>
          <dt>Current Solana mint supply</dt>
          <dd>
            {new Intl.NumberFormat('en-US', { maximumFractionDigits: market.baseDecimals }).format(
              decimal(market.baseSupply, market.baseDecimals),
            )}{' '}
            {entry.symbol}
          </dd>
        </div>
        <div>
          <dt>Pool stage</dt>
          <dd>{market.isMigrated ? 'Graduated to DAMM v2' : 'Bonding curve'}</dd>
        </div>
        <div>
          <dt>WBTC graduation target</dt>
          <dd>{decimal(a.liquidityThreshold, 8)} WBTC</dd>
        </div>
        <div>
          <dt>{market.isMigrated ? 'Final curve quote reserve' : 'Curve quote reserve'}</dt>
          <dd>{decimal(market.quoteReserve, 8)} WBTC</dd>
        </div>
        <div>
          <dt>Creator share of net curve fees</dt>
          <dd>{a.creatorShare}%</dd>
        </div>
        {market.isMigrated && market.genesisFeeBps != null && (
          <div>
            <dt>Trading fee at launch</dt>
            <dd>{market.genesisFeeBps / 100}%</dd>
          </div>
        )}
        {entry.launchTime && (
          <div>
            <dt>Launch time</dt>
            <dd>{new Date(entry.launchTime * 1000).toLocaleString()}</dd>
          </div>
        )}
      </dl>
      <a className="sf-method-link" href="#/docs/curve">
        How the pool sets the price →
      </a>
    </section>
  );
}
function ChainProof({ entry, market, example }) {
  const bitcoin = bitcoinLinks(entry.inscriptionId);
  const signature = entry.attestation,
    verified = signature?.status === 'verified' && signature.algorithm === 'ML-DSA-44';
  return (
    <section className="sf-token-section sf-receipts" id="sf-token-proof">
      <div className="sf-section-title">
        <h2>{example ? 'Available records' : 'Find this token on-chain'}</h2>
        <span>{example ? 'External token' : verified ? 'Attested genesis' : 'Genesis record'}</span>
      </div>
      {bitcoin && (
        <div className="sf-btc-record">
          <div className="sf-btc-record-head">
            <b>Bitcoin inscription</b>
            <span>Confirmed</span>
          </div>
          <p>
            This public record identifies the same Solana mint and assigns the Bitcoin share. Open its
            inscription to read the original token data.
          </p>
          <div className="sf-btc-links">
            <a href={bitcoin.inscription} target="_blank" rel="noreferrer">
              Read inscription ↗
            </a>
            <a href={bitcoin.transaction} target="_blank" rel="noreferrer">
              View Bitcoin transaction ↗
            </a>
            <a href={bitcoin.terminal}>Inspect in BTC terminal</a>
          </div>
          <small>
            Included in{' '}
            <a href={'#/terminal/' + entry.bitcoinHeight}>
              block {entry.bitcoinHeight.toLocaleString('en-US')}
            </a>
          </small>
        </div>
      )}
      <div className="sf-proof-line">
        <i className="sf-chain-sol" />
        <div>
          <b>Solana mint</b>
          <p>
            {example
              ? 'Finalized mainnet pool and mint.'
              : 'The issuance transaction shows the Solana allocation going into the launch pool.'}
          </p>
        </div>
        {entry.signature ? (
          <a href={'https://explorer.solana.com/tx/' + entry.signature} target="_blank" rel="noreferrer">
            View issuance ↗
          </a>
        ) : (
          <AccountLink addr={entry.mint} />
        )}
      </div>
      {example && (
        <div className="sf-proof-line">
          <i className="sf-chain-btc" />
          <div>
            <b>Bitcoin registration</b>
            <p>
              This external token has no Satfold inscription. Explore a signed registration from Bitcoin
              regtest.
            </p>
          </div>
          <a href="#/quantum">See test proof</a>
        </div>
      )}
      <div className="sf-proof-line">
        <i className="sf-chain-pq" />
        <div>
          <b>Post-quantum signature</b>
          <p>
            {verified
              ? 'ML-DSA-44 verified the genesis manifest and exact signed Solana issuance. The Bitcoin inscription carries the signature. This also covers a creator buy included in issuance. Later swaps use separate wallet signatures.'
              : example
                ? 'Per-launch attestations appear here for Satfold registrations.'
                : 'This registration predates the signed-genesis standard.'}
          </p>
        </div>
        {verified && (
          <Export data={signature.proof} file={entry.symbol + '-genesis-attestation.json'}>
            Proof ↓
          </Export>
        )}
      </div>
      {verified && (
        <div className="sf-detached-receipt">
          <b>Bitcoin transaction signatures</b>
          <p>
            After publication the creator can sign a separate receipt for the exact Bitcoin commit and reveal.
            Load that receipt to check the owner’s authorization for both transactions.
          </p>
          <a href={'#/bitcoin-receipt/' + entry.id}>Create or check a Bitcoin receipt →</a>
        </div>
      )}
      {verified && (
        <details>
          <summary>Signature digests</summary>
          <Fields
            rows={[
              ['Owner-key fingerprint', signature.ownerFingerprint],
              ['Manifest SHA-256', signature.manifestDigest],
              ['Signed issuance SHA-256', signature.solanaWireDigest],
              ['Attested message SHA-256', signature.messageDigest],
            ]}
          />
        </details>
      )}
      {!example && (
        <a className="sf-method-link" href={'#/mainnet-proof/' + entry.id}>
          Verify this registration →
        </a>
      )}
      {example && (
        <a
          className="sf-method-link"
          href={new URL('evidence/market-swap-simulation.json', document.baseURI).href}
          download
        >
          Download unsigned pool swap simulation ↓
        </a>
      )}
      {market && (
        <details>
          <summary>Pool accounts and receipts</summary>
          <dl className="sf-info-rows">
            {[
              ['Mint', entry.mint],
              ['Pool', market.marketPool],
              ['Quote mint', market.quoteMint],
              ['Creator', market.creator],
              ['Configuration', market.config],
              ['Fee recipient', market.accounting.feeRecipient],
            ].map(([name, value]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>
                  <AccountLink addr={value} />
                </dd>
              </div>
            ))}
            <div>
              <dt>Finalized slot</dt>
              <dd>{(market.priceSlot || market.slot).toLocaleString('en-US')}</dd>
            </div>
          </dl>
        </details>
      )}
    </section>
  );
}
const externalExample = {
  id: 'example',
  pool: EXAMPLE_POOL,
  mint: EXAMPLE_MINT,
  name: 'Satcap',
  symbol: 'SATCAP',
};

function TokenOverview({ entry, example }) {
  const quote = useLookup(),
    usd = useLookup();
  const refreshRequested = useRef(false);
  const [identity, setIdentity] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    const reading = readDirectoryIdentity(entry.mint, { signal: controller.signal }).catch(() => null);
    reading.then((value) => {
      if (!controller.signal.aborted) setIdentity(value);
    });
    return () => controller.abort();
  }, [entry.mint]);
  const market = quote.value;
  useEffect(() => {
    if (!market) return;
    const force = refreshRequested.current;
    refreshRequested.current = false;
    usd.run((signal) => readLaunchMarketData(entry, { signal, market, identity: null, force }));
  }, [entry, market]);

  const refresh = () =>
    quote.run(async (signal) => {
      const { readSharedMarket } = await import('./meteora-mainnet.mjs');
      const current = await readSharedMarket(entry.pool, entry.mint, { signal });
      if (
        !example &&
        (!current.approvedTemplate ||
          current.configHash !== entry.configHash ||
          current.config !== entry.config ||
          current.baseDecimals !== entry.decimals)
      )
        throw Error('The latest market accounts differ from the verified Bitcoin registration.');
      return current;
    });
  useEffect(() => {
    refresh();
  }, [entry, example]);
  return (
    <>
      <TokenIdentity key={entry.mint} entry={entry} example={example} meta={identity} />
      {!example && (
        <p className="sf-coin-intro">
          <span aria-hidden="true">
            <i />
            <i />
          </span>{' '}
          The Bitcoin inscription records 500M units. The other 500M were issued on Solana. This chart tracks
          the Solana pool.
        </p>
      )}
      {market ? (
        <>
          <MarketFacts entry={entry} market={market} example={example} metrics={usd} />
          <div className="km-token-grid">
            <SharedChart market={market} symbol={entry.symbol} />
            <DeliveryTrade entry={entry} example={example}><BuyRoutes
              entry={entry}
              market={market}
              verified={!example && Boolean(getMainnetTemplateByConfig(entry.config, entry.configHash))}
              quoteOnly={example}
            /></DeliveryTrade>
          </div>
        </>
      ) : (
        <div className="sf-market-read-status" role="status">
          <strong>{quote.error ? 'Live market unavailable' : 'Reading market data…'}</strong>
          {quote.error && <p>{quote.error}</p>}
        </div>
      )}
      <div className="sf-market-refresh">
        {market && (
          <span>Market data · Solana slot {(market.priceSlot || market.slot).toLocaleString('en-US')}</span>
        )}
        <button
          type="button"
          className="sf-refresh"
          onClick={() => {
            refreshRequested.current = true;
            refresh();
          }}
          disabled={quote.busy}
        >
          ↻ Refresh market
        </button>
      </div>
      <div className="sf-token-bottom">
        {example ? (
          market ? (
            <PoolMechanics entry={entry} market={market} example />
          ) : (
            <section className="sf-token-section">
              <h2>About this market</h2>
              <p>This external token trades on Solana. It has no Satfold inscription on Bitcoin.</p>
              <a className="sf-method-link" href="#/mainnet-proof">
                How a Satfold launch is split →
              </a>
            </section>
          )
        ) : (
          <ChainSupply launch={entry} title="Where the supply lives" />
        )}
        <ChainProof entry={entry} market={market} example={example} />
      </div>
      {!example && market && (
        <details className="sf-advanced-pool">
          <summary>Explore pool mechanics</summary>
          <PoolMechanics entry={entry} market={market} example={false} />
        </details>
      )}
    </>
  );
}
export function TokenMarket({ id }) {
  const registration = useLookup();
  const pins = useSyncExternalStore(subscribe, currentPins);
  const example = id === 'example';
  const load = () =>
    registration.run(async (signal) =>
      (await import('../mainnet/registry.mjs')).getVerifiedLaunch(id, { signal }),
    );
  useEffect(() => {
    if (!example) load();
  }, [id, pins, example]);
  const entry = example ? externalExample : registration.value;
  const requested = bitcoinLinks(id);
  return (
    <article className="km-token sf-room">
      <nav className="sf-market-crumb" aria-label="Breadcrumb">
        <a href="#/markets">Markets</a>
        <span>/</span>
        {entry?.symbol || 'Token'}
      </nav>
      {entry ? (
        <TokenOverview key={entry.id || entry.mint} entry={entry} example={example} />
      ) : (
        <div className="km-unavailable" role="status">
          <h1>{registration.error ? 'Registration unavailable' : 'Opening token…'}</h1>
          <p>{registration.error || 'Checking this Bitcoin inscription against the Solana launch.'}</p>
          {registration.error && (
            <div className="sf-unverified-actions">
              <button className="sf-refresh" onClick={load}>
                Retry
              </button>
              {requested && (
                <a href={requested.inscription} target="_blank" rel="noreferrer">
                  Look up the submitted inscription ↗
                </a>
              )}
            </div>
          )}
        </div>
      )}
    </article>
  );
}
