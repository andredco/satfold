import React, { lazy, Suspense, useEffect, useRef, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { Buffer } from 'buffer';
import { BRAND } from './brand.mjs';
import { Dashboard } from './dashboard.jsx';
import mark from './assets/mark.svg';
import { WalletConnect } from './wallet-connect.jsx';
import './style.css';
import './mainnet.css';
import './workspace.css';
import './satfold.css';

globalThis.Buffer ??= Buffer;

const Docs = lazy(() => import('./docs.jsx'));
const Quantum = lazy(() => import('./quantum-proof.jsx'));
const BitcoinOwnerReceipt = lazy(() => import('./bitcoin-owner-receipt.jsx'));
const Mainnet = lazy(() => import('./mainnet-workspace.jsx').then((m) => ({ default: m.MainnetWorkspace })));
const nav = [
  ['home', '#/', 'Home'],
  ['markets', '#/markets', 'Markets'],
  ['terminal', '#/terminal', 'BTC terminal'],
  ['protocol', '#/protocol', 'Protocol'],
  ['docs', '#/docs/how-it-works', 'How it works'],
];
const titles = {
  home: 'Bitcoin and Solana launchpad',
  mainnet: 'Create a token',
  markets: 'Token markets',
  token: 'Token market',
  terminal: 'Bitcoin terminal',
  docs: 'Technical guide',
  operator: 'Operator setup',
  protocol: 'Protocol earnings',
  'mainnet-proof': 'Verify a launch',
  quantum: 'Signature lab',
  'bitcoin-receipt': 'Bitcoin owner receipt',
};
const aliases = { launch: 'mainnet', standard: 'docs', verify: 'mainnet-proof', explore: 'markets' };
function listen(fn) {
  window.addEventListener('hashchange', fn);
  return () => window.removeEventListener('hashchange', fn);
}
function Workspace() {
  const hash = useSyncExternalStore(listen, () => location.hash);
  const [rawRoute, rawId = ''] = hash.replace(/^#\/?/, '').split('/');
  const route = aliases[rawRoute] || rawRoute || 'home';
  let initial = '';
  try {
    initial = decodeURIComponent(rawId);
  } catch {
    /* A malformed identifier has no lookup target. */
  }
  const active =
    {
      operator: 'mainnet',
      quantum: 'docs',
      'bitcoin-receipt': 'docs',
      token: 'markets',
      'mainnet-proof': 'docs',
    }[route] || route;
  const main = useRef(null),
    previous = useRef(hash);
  useEffect(() => {
    document.title = (titles[route] || 'Page unavailable') + ' · ' + BRAND;
    if (previous.current !== hash) {
      main.current?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
    previous.current = hash;
  }, [route, hash]);

  return (
    <div className="ws-shell" data-tone="paper">
      <a
        className="skip"
        href="#content"
        onClick={(event) => {
          event.preventDefault();
          main.current?.focus();
        }}
      >
        Skip to content
      </a>
      <header className="ws-mast">
        <div className="ws-inner ws-head">
          <a className="ws-wordmark" href="#/" aria-label={BRAND + ' home'}>
            <img src={mark} alt="" width="38" height="38" />
            {BRAND}
          </a>
          <nav className="ws-nav" aria-label="Main">
            {nav.map(([key, href, title]) => (
              <a key={key} href={href} aria-current={active === key ? 'page' : undefined}>
                {title}
              </a>
            ))}
          </nav>
          <WalletConnect />
          <a
            className="sf-head-launch"
            href="#/mainnet"
            aria-current={active === 'mainnet' ? 'page' : undefined}
          >
            Launch token
          </a>
        </div>
      </header>
      <div className="ws-body">
        <main className="ws-inner" id="content" ref={main} tabIndex="-1">
          <Suspense
            fallback={
              <p className="sf-page-loading" role="status">
                Opening {titles[route]?.toLowerCase() || 'page'}…
              </p>
            }
          >
            {route === 'home' ? (
              <Dashboard />
            ) : route === 'docs' ? (
              <Docs topic={initial} />
            ) : route === 'quantum' ? (
              <Quantum />
            ) : route === 'bitcoin-receipt' ? (
              <BitcoinOwnerReceipt key={initial} initial={initial} />
            ) : Object.hasOwn(titles, route) ? (
              <Mainnet key={hash} route={route} initial={initial} />
            ) : (
              <section className="mn-header">
                <h1>Page unavailable</h1>
                <p>
                  <a className="mn-link" href="#/">
                    Return to Satfold
                  </a>
                </p>
              </section>
            )}
          </Suspense>
        </main>
      </div>
      <footer className="ws-footer">
        <div className="ws-inner ws-footrow">
          <span className="ws-footbrand">
            <img src={mark} width="24" height="24" alt="" />
            {BRAND}
          </span>
          <div className="ws-footlinks">
            <a href="#/docs">Docs</a>
            <a href="#/operator">Operator setup</a>
            <a href="#/mainnet-proof">Verify a launch</a>
            <a href="#/quantum">Signature lab</a>
            <a href="https://github.com/andredco/satfold" target="_blank" rel="noreferrer">
              Open source
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
createRoot(document.getElementById('satfold')).render(<Workspace />);
