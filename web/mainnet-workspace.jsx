import React, { lazy, Suspense, useEffect } from 'react';
import { BitcoinTerminal } from './bitcoin-terminal.jsx';
import { ChainSupply, bitcoinLinks } from './chain-supply.jsx';
import { Markets } from './markets.jsx';
import { useLookup, Notice, Export, Panel, Heading } from './proof-controls.jsx';
const LaunchStudio = lazy(() => import('./launch-studio.jsx').then((m) => ({ default: m.LaunchStudio })));

const TokenMarket = lazy(() =>
  import('./token-market.jsx').then((module) => ({ default: module.TokenMarket })),
);
const ProtocolRevenue = lazy(() =>
  import('./protocol-revenue.jsx').then((m) => ({ default: m.ProtocolRevenue })),
);
const Operator = lazy(() => import('../mainnet/OperatorPanel.jsx'));
const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
function launchIdFromInput(input) {
  let value = input.trim();
  if (/^https?:/i.test(value)) {
    let url;
    try {
      url = new URL(value);
    } catch {
      /* Use the same input hint for malformed links. */
    }
    const parts = url?.pathname.split('/').filter(Boolean) || [];
    if (url?.origin === location.origin && /^#\/(?:token|mainnet-proof)\/[a-f0-9]{64}i0$/i.test(url.hash)) {
      value = url.hash.split('/').at(-1);
    } else if (
      url?.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      parts.length === 2 &&
      ((url.hostname === 'ordinals.com' && parts[0] === 'inscription') ||
        (url.hostname === 'mempool.space' && parts[0] === 'tx'))
    ) {
      value = parts[1];
    }
  }
  value = value.toLowerCase();
  if (/^[a-f0-9]{64}$/.test(value)) return value + 'i0';
  if (bitcoinLinks(value)) return value;
  throw Error(
    'Paste a Bitcoin reveal transaction ID, a Satfold inscription ID ending in i0, or its Ordinals or mempool.space link.',
  );
}

function Verification({ initial }) {
  const job = useLookup(),
    r = job.value;
  function inspect(input, signature) {
    job.run(async (signal) => {
      const inscriptionId = launchIdFromInput(input);
      const result = await (
        await import('./profile-mainnet.mjs')
      ).inspectMainnetLaunch({ inscriptionId, signature, signal });
      if (result.ok && result.directoryEligible && !signal.aborted) {
        const { rememberLaunch } = await import('../mainnet/registry.mjs');
        void rememberLaunch(inscriptionId, {
          config: result.manifest.config,
          configHash: result.manifest.configHash,
        }).catch(() => {});
      }
      return result;
    });
  }
  useEffect(() => {
    if (initial) inspect(initial);
  }, [initial]);
  function submit(event) {
    event.preventDefault();
    const fields = event.currentTarget.elements;
    inspect(fields.inscription.value, fields.signature.value.trim() || undefined);
  }
  const links = r?.ok && bitcoinLinks(r.inscriptionId);
  const allocation = r?.ok && { ...r.manifest, bitcoinAllocation: r.allocation.bitcoinAtGenesis };
  const issue = r?.checks.find((c) => c.status !== 'passed' && c.detail);
  return (
    <>
      <Heading title="Check a token’s launch">
        Each Satfold launch starts with one billion units. Bitcoin records 500M, and the other 500M are issued
        into a Solana trading pool. The inscription links the two.
      </Heading>
      <div className="mn-grid sf-verify-grid">
        <Panel title="Find the Bitcoin record">
          <p>
            Coin pages link directly to the inscription. You can also paste a Bitcoin explorer link here to
            match it against the Solana mint.
          </p>
          <form onSubmit={submit}>
            <label htmlFor="profile-id">Bitcoin inscription link or ID</label>
            <input
              id="profile-id"
              name="inscription"
              required
              spellCheck="false"
              maxLength="512"
              defaultValue={initial}
              placeholder="Paste a link, inscription ID or reveal transaction ID"
            />
            <details className="sf-verify-options">
              <summary>Match a specific Solana transaction</summary>
              <label htmlFor="profile-sig">
                Solana launch signature <small>Optional</small>
              </label>
              <input
                id="profile-sig"
                name="signature"
                placeholder="Read from the Bitcoin inscription"
                spellCheck="false"
              />
            </details>
            <div className="mn-actions">
              <button className="btn primary" disabled={job.busy}>
                Check both chains
              </button>
              <a className="mn-link" href="#/markets">
                Find a token in Markets
              </a>
            </div>
          </form>
          <Notice job={job} loading="Checking the Bitcoin record and Solana issuance…" />
          {r && (
            <div className="mn-output sf-verify-result" role="status">
              <h3>
                {r.ok
                  ? r.directoryEligible
                    ? 'Bitcoin and Solana records match'
                    : 'Historical registration verified'
                  : r.status === 'incomplete'
                    ? 'Waiting for complete evidence'
                    : 'The records could not be matched'}
              </h3>
              {links && (
                <>
                  <p>
                    {r.manifest.name} ({r.manifest.symbol}) appears in Bitcoin block{' '}
                    {r.bitcoinHeight.toLocaleString('en-US')}. Its inscription identifies the same Solana mint
                    and Meteora pool.
                  </p>
                  <div className="sf-verify-links">
                    <a href={links.inscription} target="_blank" rel="noreferrer">
                      View on Bitcoin ↗
                    </a>
                    <a
                      href={'https://explorer.solana.com/tx/' + r.signature}
                      target="_blank"
                      rel="noreferrer"
                    >
                      View Solana issuance ↗
                    </a>
                    <a href={links.terminal}>Inspect Bitcoin confirmations</a>
                  </div>
                </>
              )}
              {!r.ok && issue && <p>{issue.detail}</p>}
              {r.eligibilityReason && <p>{r.eligibilityReason}</p>}
              {r.ok && r.directoryEligible && (
                <p>
                  <a className="mn-link" href={'#/token/' + r.inscriptionId}>
                    Open this token’s market
                  </a>
                </p>
              )}
              <details className="sf-verification-checks">
                <summary>
                  Technical checks · {r.checks.filter((c) => c.status === 'passed').length} of{' '}
                  {r.checks.length} passed
                </summary>
                <ul className="mn-checks">
                  {r.checks.map((check) => (
                    <li key={check.id}>
                      <b>{check.status}</b>
                      <span>
                        {check.label}
                        <small>{check.detail}</small>
                      </span>
                    </li>
                  ))}
                </ul>
                {r.ok && r.attestation && (
                  <p>
                    <a className="mn-link" href={'#/bitcoin-receipt/' + r.inscriptionId}>
                      Check the Bitcoin owner receipt
                    </a>
                  </p>
                )}
                <Export file="satfold-mainnet-verification.json" data={r}>
                  Download findings
                </Export>
              </details>
            </div>
          )}
          <div className="sf-verify-guide">
            <a href="#/quantum">Try a signed Bitcoin regtest example</a>
            <a href="#/docs/proofs">Read the verification rules</a>
          </div>
        </Panel>
        <ChainSupply
          launch={allocation || undefined}
          title={r?.ok ? 'How ' + r.manifest.symbol + ' is split' : 'How the launch supply is split'}
        />
      </div>
    </>
  );
}
export function MainnetWorkspace({ route, initial }) {
  const views = {
    mainnet: (
      <Suspense fallback={<p role="status">Opening the launch studio…</p>}>
        <LaunchStudio />
      </Suspense>
    ),
    protocol: (
      <Suspense fallback={<p role="status">Reading protocol earnings…</p>}>
        <ProtocolRevenue />
      </Suspense>
    ),
    token: (
      <Suspense fallback={<p role="status">Opening token market…</p>}>
        <TokenMarket id={initial} />
      </Suspense>
    ),
    terminal: <BitcoinTerminal initial={initial} />,
    markets: <Markets initial={initial} />,
    'mainnet-proof': <Verification initial={initial} />,
    operator: loopback ? (
      <Suspense fallback={<p role="status">Loading operator setup…</p>}>
        <Operator />
      </Suspense>
    ) : (
      <p>Open operator setup on localhost.</p>
    ),
  };
  return views[route];
}
