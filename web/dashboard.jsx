import React, { useEffect, useState } from 'react';
import { MAINNET_SUPPLY } from '../mainnet/preset.mjs';
import { BRAND } from './brand.mjs';
import { AllocationMerge } from './allocation-merge.jsx';
import { LaunchRegistry } from './launch-registry.jsx';

const units = (baseUnits) => BigInt(baseUnits) / 10n ** BigInt(MAINNET_SUPPLY.decimals);
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const format = new Intl.NumberFormat('en-US');
const cap = units(MAINNET_SUPPLY.cap);
const allocations = [
  { name: 'Bitcoin', asset: 'btc', value: units(MAINNET_SUPPLY.bitcoinAllocation) },
  { name: 'Solana', asset: 'sol', value: units(MAINNET_SUPPLY.solanaAllocation) },
];

function Icon({ name, size = 18 }) {
  const paths = {
    arrow: (
      <>
        <path d="M4 10h12M11 5l5 5-5 5" />
      </>
    ),
    enter: (
      <>
        <path d="M15 4v7H4m4-4-4 4 4 4" />
      </>
    ),
    plus: <path d="M10 4v12M4 10h12" />,
    layers: (
      <>
        <path d="m2 7 8-4 8 4-8 4-8-4ZM2 10l8 4 8-4m-16 3 8 4 8-4" />
      </>
    ),
    settings: (
      <>
        <path d="M3 5h4m4 0h6M3 10h9m3 0h2M3 15h2m4 0h8" />
        <circle cx="9" cy="5" r="1.8" />
        <circle cx="13" cy="10" r="1.8" />
        <circle cx="7" cy="15" r="1.8" />
      </>
    ),
    terminal: (
      <>
        <path d="m4 6 4 4-4 4m6 0h6" />
      </>
    ),
    receipt: (
      <>
        <path d="M5 3h10v14l-2-1.3-3 1.3-3-1.3L5 17V3Zm3 4h4m-4 3h4" />
      </>
    ),
    block: (
      <>
        <path d="m3 6 7-4 7 4v8l-7 4-7-4V6Zm0 0 7 4 7-4m-7 4v8" />
      </>
    ),
    reload: (
      <>
        <path d="M16 8a6 6 0 1 0-1 7m1-12v5h-5" />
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
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {paths[name]}
    </svg>
  );
}

function Coin({ chain }) {
  if (chain === 'btc')
    return (
      <span aria-hidden="true" className="ws-coin ws-btc">
        <b>₿</b>
      </span>
    );
  return (
    <span aria-hidden="true" className="ws-coin ws-sol">
      <i />
      <i />
      <i />
    </span>
  );
}

function AllocationFigure() {
  const [mode, setMode] = useState('Tokens');
  return (
    <section className="sf-allocation" aria-labelledby="supply-title">
      <div className="sf-instrument-title">
        <h2 id="supply-title">
          <Icon name="layers" size={16} /> 1 billion tokens at launch
        </h2>
        <div className="ws-switch" role="group" aria-label="Allocation display">
          {['Tokens', 'Share'].map((item) => (
            <button key={item} type="button" aria-pressed={mode === item} onClick={() => setMode(item)}>
              {item}
            </button>
          ))}
        </div>
      </div>
      <div className="sf-stage">
        <span className="sf-stage-reticle sf-reticle-tl" aria-hidden="true" />
        <span className="sf-stage-reticle sf-reticle-br" aria-hidden="true" />
        <AllocationMerge />
      </div>
      <div className="sf-allocations">
        {allocations.map(({ name, asset, value }) => (
          <div className={'sf-allocation-side sf-side-' + asset} key={asset}>
            <div>
              <Coin chain={asset} />
              <strong key={mode}>
                {mode === 'Tokens' ? compact.format(value) : Number((value * 100n) / cap) + '%'}
              </strong>
            </div>
            <span>{name}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function exploreTokens() {
  const title = document.getElementById('launched-title');
  if (!title) return;
  title.focus({ preventScroll: true });
  title.scrollIntoView({
    behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    block: 'start',
  });
}

function HomeHero() {
  return (
    <header className="sf-hero">
      <div className="sf-hero-copy">
        <h1>
          Launch across
          <span>
            Bitcoin <i>&amp;</i> Solana.
          </span>
        </h1>
        <p>
          {BRAND} launches one token across two chains. Bitcoin records 500 million units in an inscription.
          The other 500 million start in a WBTC market on Solana, where trades set the chart price.
        </p>
        <div className="sf-hero-actions">
          <a className="sf-primary" href="#/mainnet">
            Create a token <Icon name="arrow" size={18} />
          </a>
          <button type="button" className="sf-secondary" onClick={exploreTokens}>
            Explore tokens <span aria-hidden="true">↓</span>
          </button>
        </div>
      </div>
      <AllocationFigure />
    </header>
  );
}

function BitcoinTerminal() {
  const [query, setQuery] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [tip, setTip] = useState(null);
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    import('./mainnet-bitcoin.mjs')
      .then(({ getBitcoinTip }) => getBitcoinTip({ signal: controller.signal }))
      .then((block) => {
        if (!controller.signal.aborted) setTip(block);
      })
      .catch(() => {
        if (!controller.signal.aborted) setTip(null);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [attempt]);
  function inspect(event) {
    event.preventDefault();
    location.hash = '/terminal/' + encodeURIComponent(query.trim() || 'tip');
  }
  return (
    <section className="ws-card ws-terminal" aria-labelledby="terminal-title">
      <div className="ws-cardhead">
        <h2 id="terminal-title">
          <Icon name="terminal" />
          BTC terminal
        </h2>
        <a className="ws-textlink" href="#/terminal" aria-label="Open BTC terminal">
          <Icon name="arrow" size={17} />
        </a>
      </div>
      <form onSubmit={inspect}>
        <label htmlFor="ws-terminal-input">Find a transaction, inscription or block</label>
        <div className="ws-query">
          <input
            id="ws-terminal-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Enter ID or block height"
            autoComplete="off"
            spellCheck={false}
            maxLength={100}
          />
          <button aria-label="Inspect Bitcoin record" type="submit">
            <Icon name="enter" size={19} />
          </button>
        </div>
      </form>
      <div className="ws-tip">
        <span>Latest block</span>
        <span role="status">
          {busy ? (
            'Reading…'
          ) : tip ? (
            <a href={'#/terminal/' + tip.height}>#{format.format(tip.height)}</a>
          ) : (
            'Unavailable'
          )}
        </span>
        <button
          type="button"
          aria-label="Refresh latest block"
          disabled={busy}
          onClick={() => setAttempt((count) => count + 1)}
        >
          <Icon name="reload" size={14} />
        </button>
      </div>
    </section>
  );
}

function SupplyGuide() {
  return (
    <section className="ws-card sf-home-docs sf-supply-guide" aria-labelledby="sf-supply-guide-title">
      <h2 id="sf-supply-guide-title">How can one token be on two chains?</h2>
      <p>
        The Bitcoin inscription names the exact Solana token address. That link lets you check that both
        halves belong to the same launch, even if another coin copies its ticker.
      </p>
      <details>
        <summary>What happens when I buy?</summary>
        <p>
          You can start with BTC or SOL. The direct route converts your payment to wrapped bitcoin (WBTC),
          buys from the Solana pool and delivers tokens to your Solana wallet. Conversion costs and trade size
          affect your final price. Native-enabled coins also offer Bitcoin delivery at a quote from the same pool.
        </p>
      </details>
      <details>
        <summary>How is the market cap calculated?</summary>
        <p>
          Satfold multiplies the market price per token by the full one-billion-token supply. This is the
          fully diluted valuation (FDV). The 24-hour volume counts trading in the displayed pool.
        </p>
      </details>
      <a className="ws-textlink" href="#/docs/how-it-works">
        See the supply breakdown <Icon name="arrow" size={16} />
      </a>
    </section>
  );
}

export function Dashboard() {
  return (
    <div className="sf-home">
      <HomeHero />
      <LaunchRegistry />
      <div className="sf-evidence-grid">
        <SupplyGuide />
        <BitcoinTerminal />
      </div>
      <section className="sf-proof-strip" aria-labelledby="ws-signature-proof">
        <div className="sf-signature-symbol" aria-hidden="true">
          <svg viewBox="0 0 64 64" fill="none">
            <path d="M10 29c-3-15 12-23 21-16s2 24-8 23c-10 0-11-16 4-22s30 5 25 19c-4 12-20 15-24 4s5-16 11-10c6 7-2 23-13 26" />
          </svg>
        </div>
        <div>
          <h2 id="ws-signature-proof">Post-quantum signature proof</h2>
          <p>Check the launch owner’s ML-DSA-44 signature and see what happens when a signed byte changes.</p>
        </div>
        <a href="#/quantum" className="sf-secondary">
          Try the proof <Icon name="arrow" size={16} />
        </a>
      </section>
    </div>
  );
}
