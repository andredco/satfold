import React, { useEffect, useState } from 'react';
import { EXAMPLE_MINT, EXAMPLE_POOL } from '../mainnet/market-history.mjs';
import { MAINNET_SUPPLY } from '../mainnet/preset.mjs';
import recordedCurve from '../mainnet/satcap-curve.json';
import { useLookup } from './proof-controls.jsx';
import './docs.css';
import { HowItWorks } from './how-it-works.jsx';

const topics = [
  [
    'how-it-works',
    'How it works',
    'How Satfold works',
    'Follow the supply from the Bitcoin inscription to the Solana market, then see where your payment goes and which wallet receives the tokens.',
  ],
  [
    'launch',
    'Launch & supply',
    'How a launch works',
    'One launch creates a Bitcoin ownership record and a Solana mint. Their starting allocations add up to one billion tokens.',
  ],
  [
    'trading',
    'Payment routes',
    'Buying with BTC or SOL',
    'The market quotes the token in WBTC. Your payment currency determines how you reach it.',
  ],
  [
    'curve',
    'Price formation',
    'Inside the bonding curve',
    'Follow how the marginal token price changes as a Meteora pool accumulates WBTC.',
  ],
  [
    'proofs',
    'Signature & chain proofs',
    'Verify a launch',
    'A Bitcoin inscription carries a post-quantum signature linking the launch manifest to the signed Solana issuance.',
  ],
  [
    'fees',
    'Fees & receipts',
    'Trace a trading fee',
    'The rate a trader pays and the amount the creator earns are two different figures.',
  ],
];
const upstream = {
  curve: ['Meteora DBC formulas', 'https://docs.meteora.ag/core-products/dbc/formulas'],
  ord: ['Ordinals inscription format', 'https://docs.ordinals.com/inscriptions.html'],
  fips: ['NIST FIPS 204', 'https://csrc.nist.gov/pubs/fips/204/final'],
  jup: ['Jupiter swap documentation', 'https://developers.jup.ag/docs/swap/index'],
  lifi: ['LI.FI Bitcoin routing', 'https://docs.li.fi/introduction/lifi-architecture/bitcoin-overview'],
};
const number = new Intl.NumberFormat('en-US');
function Sources({ links }) {
  return (
    <div className="doc-sources">
      <span>Source material</span>
      {links.map((key) => (
        <a key={key} href={upstream[key][1]} target="_blank" rel="noreferrer">
          {upstream[key][0]}
        </a>
      ))}
    </div>
  );
}
function Switch({ value, options, onChange, label }) {
  return (
    <div className="doc-switch" role="group" aria-label={label}>
      {options.map((option) => (
        <button type="button" key={option} aria-pressed={option === value} onClick={() => onChange(option)}>
          {option}
        </button>
      ))}
    </div>
  );
}
function Supply() {
  const base = 10n ** BigInt(MAINNET_SUPPLY.decimals);
  const count = (units) => number.format(BigInt(units) / base);
  return (
    <>
      <figure className="doc-figure">
        <figcaption>Genesis allocation</figcaption>
        <div className="doc-total">
          <b>{count(MAINNET_SUPPLY.cap)}</b>
          <span>fixed global supply</span>
        </div>
        <div className="doc-split-bars" aria-hidden="true">
          <i />
          <i />
        </div>
        <div className="doc-halves">
          <div>
            <span>Bitcoin inscription</span>
            <b>{count(MAINNET_SUPPLY.bitcoinAllocation)}</b>
            <small>Assigned to the genesis owner key</small>
          </div>
          <div>
            <span>Solana mint</span>
            <b>{count(MAINNET_SUPPLY.solanaAllocation)}</b>
            <small>Issued into the WBTC market</small>
          </div>
        </div>
      </figure>
      <h2>Why both chains belong to the same token</h2>
      <p>
        The Bitcoin inscription contains the Solana mint address. The signed Solana launch commits to the same
        token details, including the Bitcoin owner key. On a coin page, choose “View on Bitcoin” to open its
        inscription and compare the mint address. A matching name or ticker alone cannot identify a launch.
      </p>
      <h2>One chart for the launch market</h2>
      <p>
        Meteora trades set the chart price in WBTC per token. Starting with BTC or SOL is a choice of payment
        currency. After converting to WBTC, either buyer can use the same Solana pool. The Bitcoin inscription
        records the initial allocation. It has no separate market price or automatic exchange into the Solana
        mint.
      </p>
      <p>
        The directory’s market cap is a fully diluted valuation (FDV). For example, at a hypothetical price of
        $0.001 per token, the one billion units together imply a $1 million FDV. The separate 24-hour volume
        figure measures how much traded through the displayed pool.
      </p>
      <h2>From token idea to public receipts</h2>
      <ol className="doc-process">
        <li>
          <strong>Choose the launch terms.</strong> Enter a name and symbol, choose an active fee tier, and
          optionally add artwork or a first buy in SOL. Review the creator share, fee recipients and costs
          before signing.
        </li>
        <li>
          <strong>Anchor the Bitcoin inventory.</strong> Native-enabled launches first reserve the future
          Solana mint, create the matching Bitcoin inventory output and wait for six confirmations. The Solana
          issuance commits its outpoint and checkpoint.
        </li>
        <li>
          <strong>Issue on Solana.</strong> The creator’s wallet signs the launch. Meteora creates the SPL
          mint and WBTC pool. The verifier checks issuance into the pool vault and revocation of mint and
          freeze authority.
        </li>
        <li>
          <strong>Inscribe on Bitcoin.</strong> The launch owner signs the registration with ML-DSA-44. A
          separately funded Bitcoin wallet publishes it in a reveal transaction. Save the owner key and launch
          receipt for recovery.
        </li>
        <li>
          <strong>Open the market.</strong> The directory lists the token after its registration passes
          Bitcoin, Solana and configuration checks. The coin page links to the accounts and transactions used
          for that decision.
        </li>
      </ol>
      <p>
        Native-enabled launches use the Satfold Bitcoin UTXO rules. A fill consumes a registered token output
        and divides its units between the buyer and the seller’s remaining inventory. The on-chain commitment
        and the signed fill receipt let anyone replay that division. Historical registration-only launches
        preserve their opening record.
      </p>
      <a className="doc-action" href="#/mainnet">
        Open launch studio
      </a>
      <Sources links={['ord', 'curve']} />
    </>
  );
}
function Trading() {
  const [path, setPath] = useState('Buy with SOL');
  const routes = {
    'Buy with SOL': [
      'SOL',
      'SOL → WBTC',
      'Solana tokens',
      'Your wallet approves one atomic transaction containing conversion and purchase at the verified Meteora pool. Both legs succeed together. Any surplus WBTC from an exact-input leg stays with your wallet.',
    ],
    'Sell for SOL': [
      'Solana tokens',
      'Pool → WBTC',
      'SOL',
      'A sale spends the selected token quantity and converts the pool proceeds into SOL in the same transaction. The wallet quote sets a minimum and accounts for network fees and account rent.',
    ],
    'Receive on Bitcoin': [
      'BTC',
      'Co-signed Bitcoin sale',
      'Bitcoin units',
      'The buyer chooses a confirmed ordinary BTC input and approves the exact Bitcoin order. The inventory owner checks the same Meteora reference and countersigns. The Bitcoin transaction pays the seller and moves token units into the buyer’s output. Save the order, then reserve that output.',
    ],
    'Fund with BTC': [
      'Native BTC',
      'Cross-chain funding',
      'SOL to trade',
      'The optional provider route funds your connected Solana address. A fresh authenticated provider quote and a Bitcoin refund address are required before paying. Once funds arrive, approve the Solana trade separately.',
    ],
  };
  const [input, via, output, detail] = routes[path];
  return (
    <>
      <figure className="doc-figure">
        <figcaption>Payment and delivery</figcaption>
        <Switch label="Trade route" value={path} options={Object.keys(routes)} onChange={setPath} />
        <div className="doc-track">
          <div>
            <small>Spend</small>
            <b>{input}</b>
          </div>
          <i aria-hidden="true" />
          <div>
            <small>Execution</small>
            <b>{via}</b>
          </div>
          <i aria-hidden="true" />
          <div>
            <small>Receive</small>
            <b>{output}</b>
          </div>
        </div>
        <p aria-live="polite">{detail}</p>
      </figure>
      <h2>From a quote to a receipt</h2>
      <p>
        The app verifies the mint, canonical WBTC quote and registered Meteora pool. It resolves the pool used
        after graduation where supported. An executable trade requires available liquidity and a successful
        review. Check the exact output, network fee and receiving address in your wallet.
      </p>
      <h2>Bitcoin settlement and the chart</h2>
      <p>
        BTC orders for the Bitcoin allocation use one satoshi of BTC per satoshi of WBTC input to the
        reference quote. A native Bitcoin fill does not trade in the Solana pool. The chart and reported pool
        volume continue to measure Meteora activity. New quotes move as that market changes.
      </p>
      <div className="doc-actions">
        <a className="doc-action" href="#/docs/how-it-works">
          Replay a Bitcoin purchase
        </a>
        <a className="doc-action" href="#/token/example">
          Inspect the external market
        </a>
      </div>
      <Sources links={['curve', 'ord', 'jup']} />
    </>
  );
}
function Curve() {
  const job = useLookup(),
    [index, setIndex] = useState(24);
  const [lastRead, setLastRead] = useState(null);
  const read = () =>
    job.run(async (signal) => {
      const { readSharedMarket } = await import('./meteora-mainnet.mjs');
      const market = await readSharedMarket(EXAMPLE_POOL, EXAMPLE_MINT, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(18000)]),
      });
      if (
        market.pool !== recordedCurve.pool ||
        market.baseMint !== recordedCurve.baseMint ||
        market.quoteMint !== recordedCurve.quoteMint ||
        market.baseDecimals !== recordedCurve.baseDecimals ||
        market.quoteDecimals !== recordedCurve.quoteDecimals ||
        market.slot < recordedCurve.slot
      )
        throw Error('The latest read does not match the recorded market.');
      return market;
    });
  useEffect(() => {
    read();
  }, []);
  useEffect(() => {
    if (job.value) setLastRead(job.value);
  }, [job.value]);
  const market = job.value || lastRead || recordedCurve;
  const points = market.curve;
  const last = points.at(-1),
    first = points[0];
  const selected = points[Math.min(index, points.length - 1)];
  const range = points.length > 1 && last.reserve > first.reserve && last.price > first.price;
  const x = (p) => 58 + (466 * (p.reserve - first.reserve)) / (last.reserve - first.reserve);
  const y = (p) => 158 - (128 * (p.price - first.price)) / (last.price - first.price);
  return (
    <>
      <figure className="doc-figure doc-curve">
        <figcaption>Configured launch curve · Satcap / WBTC</figcaption>
        {range ? (
          <>
            <div className="doc-curve-readout">
              <div>
                <small>WBTC reserve</small>
                <b>{selected.reserve.toLocaleString('en-US', { maximumFractionDigits: 8 })}</b>
              </div>
              <div>
                <small>WBTC sats per token</small>
                <b>{(selected.price * 1e8).toLocaleString('en-US', { maximumSignificantDigits: 7 })}</b>
              </div>
            </div>
            <svg
              viewBox="0 0 560 188"
              role="img"
              aria-label="Configured marginal price rising with WBTC reserve in the example pool"
            >
              <defs>
                <linearGradient id="dc-fill" x1="0" x2="0" y1="0" y2="1">
                  <stop stopColor="#be86fd" stopOpacity=".40" />
                  <stop offset="1" stopColor="#be86fd" stopOpacity=".03" />
                </linearGradient>
              </defs>
              {[0, 1, 2, 3].map((i) => (
                <line
                  key={i}
                  x1="58"
                  x2="524"
                  y1={30 + (i * 128) / 3}
                  y2={30 + (i * 128) / 3}
                  stroke="#48434c"
                  strokeDasharray="3 5"
                />
              ))}
              <path
                d={'M58 158 ' + points.map((p) => 'L' + x(p) + ' ' + y(p)).join(' ') + ' L524 158 Z'}
                fill="url(#dc-fill)"
              />
              <path
                d={points.map((p, i) => (i ? 'L' : 'M') + x(p) + ' ' + y(p)).join(' ')}
                fill="none"
                stroke="#c5a1fa"
                strokeWidth="3"
              />
              <g fill="#e2d8e7" fontSize="12">
                <text x="49" y="34" textAnchor="end">
                  {Number((last.price * 1e8).toPrecision(3))}
                </text>
                <text x="49" y="159" textAnchor="end">
                  {Number((first.price * 1e8).toPrecision(3))}
                </text>
                <text x="58" y="181">
                  {Number(first.reserve.toPrecision(3))} WBTC
                </text>
                <text x="524" y="181" textAnchor="end">
                  {Number(last.reserve.toPrecision(4))} WBTC
                </text>
              </g>
              <line
                x1={x(selected)}
                x2={x(selected)}
                y1={y(selected)}
                y2="158"
                stroke="#fda651"
                strokeDasharray="4 4"
              />
              <circle cx={x(selected)} cy={y(selected)} r="5" fill="#ffa74e" />
            </svg>
            <label>
              Explore the reserve{' '}
              <input
                type="range"
                min="0"
                max={points.length - 1}
                value={index}
                onChange={(e) => setIndex(Number(e.target.value))}
              />
            </label>
            <small>
              {market === recordedCurve ? 'Recorded mainnet snapshot' : 'Live mainnet read'} · finalized
              Solana slot {number.format(market.slot)}. These points describe possible pool states.
            </small>
          </>
        ) : (
          <p>The selected pool configuration has no plottable range.</p>
        )}
        <div className="doc-curve-source">
          <a href={'https://explorer.solana.com/address/' + market.config} target="_blank" rel="noreferrer">
            Pool configuration ↗
          </a>
          <button type="button" onClick={read} disabled={job.busy}>
            {job.busy ? 'Checking mainnet…' : 'Refresh from mainnet'}
          </button>
        </div>
        {job.error && (
          <small role="status">
            The live read is unavailable. The chart still shows the finalized slot above.
          </small>
        )}
      </figure>
      <h2>Read the axes</h2>
      <p>
        The horizontal axis measures quote reserve in WBTC. The vertical axis measures the marginal price in
        satoshi-sized subdivisions of WBTC. A trade can cross multiple prices as it consumes liquidity. The
        price-history tab on the coin page uses indexed trades.
      </p>
      <h2>Graduation</h2>
      <p>
        The DBC configuration contains price ranges, liquidity in each range and a WBTC reserve threshold. On
        reaching the threshold the curve becomes eligible to migrate. The coin page checks the graduated pool
        account. A launch fee tier configures the initial DAMM v2 fee and the market page reads current terms
        on-chain.
      </p>
      <a className="doc-action" href={'#/markets/' + EXAMPLE_POOL}>
        Inspect pool accounts
      </a>
      <Sources links={['curve']} />
    </>
  );
}
function Proofs() {
  return (
    <>
      <figure className="doc-figure">
        <figcaption>Evidence carried across chains</figcaption>
        <div className="doc-proof-flow">
          <div>
            <small>01 · Solana</small>
            <b>Signed issuance</b>
            <span>Manifest hash in the transaction memo</span>
          </div>
          <div>
            <small>02 · Launch owner</small>
            <b>ML-DSA-44</b>
            <span>Sign the manifest and issuance identifiers</span>
          </div>
          <div>
            <small>03 · Bitcoin</small>
            <b>Genesis reveal</b>
            <span>Witness contains the signature and registration</span>
          </div>
        </div>
      </figure>
      <h2>What the owner signs</h2>
      <p>
        The v2 owner signs a domain-separated statement that binds the canonical launch manifest, Solana
        transaction signature and SHA-256 digest of the complete signed Solana transaction. The manifest
        identifies the mint, supply, allocation, owner key and pool configuration. A change to the authorized
        bytes invalidates the signature.
      </p>
      <h2>What the verifier checks</h2>
      <dl className="doc-defs">
        <div>
          <dt>Bitcoin</dt>
          <dd>
            Recompute the block-header hash and proof of work, transaction inclusion and witness commitment.
            Read the inscription body from the confirmed reveal. Chain status uses public Bitcoin data
            providers.
          </dd>
        </div>
        <div>
          <dt>Solana</dt>
          <dd>
            Fetch the finalized signed issuance and execution metadata. Check its memo, mint and vault,
            supply, revoked authorities, and the exact approved Meteora configuration.
          </dd>
        </div>
        <div>
          <dt>Post-quantum signature</dt>
          <dd>
            Use the inscribed public key to check the 2,420-byte ML-DSA-44 signature. This authenticates
            Satfold launch data. Bitcoin spending, Solana wallet authorization, ordinary swaps and chain
            consensus retain their native cryptography.
          </dd>
        </div>
      </dl>
      <h2>Sign the Bitcoin transactions after publication</h2>
      <p>
        The commit and reveal get their final transaction IDs once signed. The launch owner can then create a
        separate, downloadable receipt with one ML-DSA-44 signature for each Bitcoin transaction. It binds the
        exact serialized bytes, including the witnesses, to the same genesis and Solana issuance. A buyer can
        verify the receipt and compare it against Bitcoin mainnet.
      </p>
      <div className="doc-actions">
        <a className="doc-action" href="#/bitcoin-receipt">
          Check a Bitcoin owner receipt
        </a>
        <a className="doc-action" href="#/quantum">
          Try the signature lab
        </a>
        <a className="doc-action" href="#/mainnet-proof">
          Verify a mainnet inscription
        </a>
      </div>
      <Sources links={['fips', 'ord']} />
    </>
  );
}
function Fees() {
  const [bps, setBps] = useState(100);
  const input = 1000000n,
    fee = (input * BigInt(bps)) / 10000n,
    meteora = fee / 5n,
    creator = (fee - meteora) / 4n,
    partner = fee - meteora - creator;
  const parts = [
    ['Meteora', meteora],
    ['Creator', creator],
    ['Launchpad', partner],
  ];
  return (
    <>
      <figure className="doc-figure">
        <figcaption>One illustrative swap</figcaption>
        <div className="doc-fee-title">
          <b>{(bps / 100).toFixed(2)}%</b>
          <span>trading fee on 0.01 WBTC</span>
        </div>
        <label>
          Choose a fee{' '}
          <input
            type="range"
            min="25"
            max="300"
            value={bps}
            onChange={(e) => setBps(Number(e.target.value))}
          />
        </label>
        <div className="doc-stack">
          {parts.map(([label, count], i) => (
            <span key={label} style={{ flexGrow: Number(count) }} data-color={i} />
          ))}
        </div>
        <div className="doc-fee-values">
          {parts.map(([label, count], i) => (
            <div key={label}>
              <small>
                <i data-color={i} />
                {label}
              </small>
              <b>{number.format(count)} sats</b>
            </div>
          ))}
        </div>
        <small>
          Example uses quote-side fees, a 25% creator share of net fees and no referral. “Sats” here are 10⁻⁸
          WBTC.
        </small>
      </figure>
      <h2>Trading fee versus creator share</h2>
      <p>
        Creators select an activated Meteora fee tier between 0.25% and 3%, in increments of 0.01%. Meteora
        takes its protocol share. The configuration divides the remaining trading fee between the creator and
        the launchpad. The studio reads those settings before wallet approval.
      </p>
      <h2>Earned versus claimable</h2>
      <p>
        The protocol ledger reads finalized pool accounts. It reports WBTC trading fees and SOL creation fees
        independently. Past claims and per-swap rounding can leave a range for lifetime partner earnings. The
        ledger labels the proven minimum and exports both bounds. Migrated-pool LP income and external route
        fees fall outside this report.
      </p>
      <a className="doc-action" href="#/protocol">
        Open protocol earnings
      </a>
      <Sources links={['curve']} />
    </>
  );
}
const bodies = {
  'how-it-works': HowItWorks,
  launch: Supply,
  trading: Trading,
  curve: Curve,
  proofs: Proofs,
  fees: Fees,
};
export default function Docs({ topic }) {
  const [id, , title, intro] = topics.find((t) => t[0] === topic) || topics[0];
  const Body = bodies[id];
  return (
    <div className="doc-shell">
      <aside className="doc-rail">
        <span>Technical guide</span>
        <nav aria-label="Documentation topics">
          {topics.map(([key, label]) => (
            <a key={key} href={'#/docs/' + key} aria-current={key === id ? 'page' : undefined}>
              {label}
            </a>
          ))}
        </nav>
        <a
          className="doc-source"
          href="https://github.com/andredco/satfold/archive/refs/heads/main.zip"
        >
          Download source ↓
        </a>
      </aside>
      <article className="doc-body">
        <header>
          <small>Satfold documentation</small>
          <h1>{title}</h1>
          <p>{intro}</p>
        </header>
        <Body key={id} />
      </article>
    </div>
  );
}
