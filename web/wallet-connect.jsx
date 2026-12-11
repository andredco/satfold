import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  chooseWallet, closeWalletPicker, disconnectWallet, discoverWallets, getWalletSnapshot,
  isWalletRequest, openWalletPicker, selectWalletChain, subscribeWallet, walletOptions,
} from './wallet-session.mjs';
import mark from './assets/mark.svg';
import phantom from './assets/wallets/phantom.svg';
import solflare from './assets/wallets/solflare.svg';
import unisat from './assets/wallets/unisat.png';
import metamask from './assets/wallets/metamask.svg';
import './wallet-connect.css';

const networks = { solana: 'Solana', bitcoin: 'Bitcoin' };
// Provider marks identify their respective wallets. Local files avoid third-party image requests.
// Phantom and Solflare: github.com/anza-xyz/wallet-adapter/tree/master/packages/wallets
// UniSat: github.com/unisat-wallet/extension/tree/master/build/_raw/images/logo
// MetaMask: github.com/MetaMask/metamask-extension/tree/main/app/images/logo
const brands = new Map([
  ['Phantom', { logo: phantom, site: 'https://phantom.com/' }],
  ['Solflare', { logo: solflare, site: 'https://www.solflare.com/' }],
  ['UniSat', { logo: unisat, site: 'https://unisat.io/' }],
  ['MetaMask', { logo: metamask, site: 'https://metamask.io/' }],
]);
const availableFrom = { solana: ['Phantom', 'Solflare'], bitcoin: ['UniSat', 'MetaMask'] };
const short = (address) => address.slice(0, 4) + '…' + address.slice(-4);

function WalletIcon({ name = 'wallet' }) {
  const lines = {
    wallet: <><path d="M3 7.5 16.4 4l1.3 3.5M19 11V8.8A1.3 1.3 0 0 0 17.7 7.5H4.5A1.5 1.5 0 0 0 3 9v9a1.5 1.5 0 0 0 1.5 1.5h13.2A1.3 1.3 0 0 0 19 18.2V16" /><path d="M20 11.2h-3.6a2.2 2.2 0 1 0 0 4.4H20z" /></>,
    close: <path d="m7 7 10 10M17 7 7 17" />,
    next: <path d="m9.5 6 6 6-6 6" />,
    external: <path d="M7 17 17 7M7 7h10v10" />,
    lock: <><rect x="5.5" y="10" width="13" height="10" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></>,
    copy: <><rect x="8" y="8" width="11" height="12" rx="2" /><path d="M15 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h2" /></>,
    check: <path d="m5 12 4.4 4.4L19 7" />,
  };
  return <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">{lines[name]}</svg>;
}

function ChainMark({ network }) {
  if (network === 'solana')
    return <svg className="sf-wallet-chainmark" aria-hidden="true" viewBox="0 0 20 20"><rect x=".5" y=".5" width="19" height="19" rx="6" fill="#252229" /><path d="m5.8 5.8.8-.8h8.5l-1.8 2H4.7z" fill="#a492ff" /><path d="M4.7 9h8.5l1.9 2H6.6z" fill="#8ed4d3" /><path d="M6.6 13h8.5l-1.8 2H4.7z" fill="#7fe6b5" /></svg>;
  return <svg className="sf-wallet-chainmark" aria-hidden="true" viewBox="0 0 20 20"><circle cx="10" cy="10" r="9.5" fill="#ed8d14" /><path fill="#fff" transform="rotate(12 10 10)" d="M8.4 3.9h1.1v1.5h1V3.9h1.1v1.6c2 .2 3.2 1.1 3 2.8 0 .8-.5 1.5-1.2 1.9 1.1.4 1.7 1.1 1.5 2.4-.2 1.7-1.5 2.5-3.3 2.6v1.5h-1.1v-1.5h-1v1.5H8.4v-1.5H5.7v-1.5h1.2V6.9H5.7V5.4h2.7zm.7 3v2.4h1.4c1 0 1.7-.4 1.7-1.2 0-.9-.7-1.2-1.8-1.2zm0 4v2.8h1.6c1.2 0 1.9-.5 1.9-1.4 0-.9-.8-1.4-2-1.4z" /></svg>;
}

function ProviderMark({ name }) {
  const brand = brands.get(name);
  return (
    <span className="sf-wallet-provider-mark" data-brand={brand ? name : undefined} aria-hidden="true">
      {brand ? <img src={brand.logo} alt="" width="38" height="38" /> : <WalletIcon />}
    </span>
  );
}

function Account({ account, network }) {
  const [copyStatus, setCopyStatus] = useState('');
  const address = useRef(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(account.address);
      setCopyStatus('Copied');
    } catch {
      const range = document.createRange();
      range.selectNodeContents(address.current);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      setCopyStatus('Address selected. Use your device’s copy command.');
    }
  }
  return (
    <section className="sf-wallet-account" aria-label="Connected account">
      <div className="sf-wallet-account-provider">
        <ProviderMark name={account.name} />
        <div><strong>{account.name}</strong><span>{networks[network]} mainnet</span></div>
        <span className="sf-wallet-connected"><i aria-hidden="true" />Connected</span>
      </div>
      <div className="sf-wallet-address">
        <span>Wallet address</span>
        <div><strong ref={address}>{account.address}</strong>
          <button type="button" onClick={copy} aria-label="Copy wallet address" title="Copy address">
            <WalletIcon name={copyStatus === 'Copied' ? 'check' : 'copy'} />
          </button>
        </div>
        {copyStatus && <span role="status">{copyStatus}</span>}
      </div>
      <button className="sf-wallet-disconnect" type="button" onClick={() => disconnectWallet(network).catch(() => {})}>Disconnect wallet</button>
    </section>
  );
}

function WalletList({ choices, network, busy, onChoose }) {
  const links = availableFrom[network].filter((name) => !choices.some((choice) => choice.name === name));
  return (
    <div className="sf-wallet-list">
      {choices.length > 0 && (
        <section aria-label="Detected wallets">
          <h3>Detected in this browser</h3>
          <div className="sf-wallet-options">
            {choices.map((choice, index) => (
              <button key={choice.kind + choice.name + index} type="button" aria-label={choice.name}
                disabled={busy} onClick={() => onChoose(choice)}>
                <ProviderMark name={choice.name} />
                <span className="sf-wallet-provider-name">{choice.name}</span>
                {network === 'bitcoin' && choice.kind === 'phantom' && <span className="sf-wallet-row-note">Address only</span>}
                <WalletIcon name="next" />
              </button>
            ))}
          </div>
        </section>
      )}
      {links.length > 0 && (
        <section aria-label="Wallet websites">
          <h3>{choices.length ? 'Other wallets' : 'Compatible wallets'}</h3>
          <div className="sf-wallet-options">
            {links.map((name) => (
              <a key={name} href={brands.get(name).site} target="_blank" rel="noreferrer"
                aria-label={'Visit ' + name + ' website (opens in a new tab)'}>
                <ProviderMark name={name} /><span className="sf-wallet-provider-name">{name}</span>
                <span className="sf-wallet-row-note">Visit site</span><WalletIcon name="external" />
              </a>
            ))}
          </div>
        </section>
      )}
      {!choices.length && <p className="sf-wallet-empty">
        <strong>No {networks[network]} wallet detected.</strong> Open Satfold in your wallet’s browser or enable a compatible extension.
      </p>}
    </div>
  );
}

function trapFocus(event) {
  if (event.key !== 'Tab') return;
  const controls = event.currentTarget.querySelectorAll('button:not(:disabled), a[href]');
  if (!controls.length) return;
  const start = controls[0], end = controls[controls.length - 1];
  if (event.shiftKey && document.activeElement === start) {
    event.preventDefault();
    end.focus();
  } else if (!event.shiftKey && document.activeElement === end) {
    event.preventDefault();
    start.focus();
  }
}

export function WalletConnect() {
  const state = useSyncExternalStore(subscribeWallet, getWalletSnapshot);
  const dialog = useRef(null);
  const [choosing, setChoosing] = useState('');
  const picker = state.picker;
  const open = Boolean(picker);
  useEffect(() => { discoverWallets(); }, []);
  useEffect(() => {
    if (open && !dialog.current.open) dialog.current.showModal();
    if (!open && dialog.current.open) dialog.current.close();
  }, [open]);
  const connected = state.solana || state.bitcoin;
  const network = picker?.chain || 'solana';
  const current = state[network];
  function choose(choice) {
    setChoosing(choice.name);
    chooseWallet(choice);
  }
  return (
    <>
      <button type="button" className="sf-wallet-trigger" aria-haspopup="dialog"
        title={connected ? 'Manage connected wallets' : 'Connect a wallet'}
        onClick={() => openWalletPicker(connected && !state.solana ? 'bitcoin' : 'solana')}>
        {connected ? <ProviderMark name={connected.name} /> : <WalletIcon />}
        <span className="sf-wallet-full">{connected ? short(connected.address) : 'Connect wallet'}</span>
        <span className="sf-wallet-small">{connected ? 'Wallets' : 'Connect'}</span>
      </button>
      <dialog className="sf-wallet-dialog" ref={dialog} aria-labelledby="sf-wallet-title"
        aria-describedby="sf-wallet-intro" onKeyDown={trapFocus}
        onCancel={(event) => { event.preventDefault(); closeWalletPicker(); }}
        onClick={(event) => {
          if (event.target !== dialog.current) return;
          const bounds = dialog.current.getBoundingClientRect();
          if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom)
            closeWalletPicker();
        }}>
        {picker && <>
          <div className="sf-wallet-body">
            <div className="sf-wallet-dialog-head">
              <div className="sf-wallet-wordmark"><img src={mark} width="25" height="25" alt="" />Satfold</div>
              <button type="button" className="sf-wallet-close" aria-label="Close wallets" onClick={closeWalletPicker}><WalletIcon name="close" /></button>
            </div>
            <h2 id="sf-wallet-title">Your wallets</h2>
            <p id="sf-wallet-intro">{current ? 'Manage your connected account.'
              : isWalletRequest() ? 'Connect a wallet to continue on ' + networks[network] + '.'
              : 'Choose a network to connect your wallet.'}</p>
            <div className="sf-wallet-chains" role="group" aria-label="Wallet network">
              {Object.entries(networks).map(([id, label]) => (
                <button key={id} type="button" aria-label={label} aria-pressed={id === network}
                  disabled={picker.busy || (isWalletRequest() && id !== network)} onClick={() => selectWalletChain(id)}>
                  <ChainMark network={id} />{label}{state[id] && <i className="sf-wallet-chain-dot" title="Connected" />}
                </button>
              ))}
            </div>
            {current ? <Account key={current.address} account={current} network={network} />
              : <WalletList network={network} choices={walletOptions(network)} busy={picker.busy} onChoose={choose} />}
            {picker.busy && <p className="sf-wallet-feedback" role="status">Approve the connection in {choosing || 'your wallet'}…</p>}
            {picker.error && <p className="sf-wallet-feedback sf-wallet-error" role="alert">{picker.error}</p>}
          </div>
          <footer className="sf-wallet-foot"><WalletIcon name="lock" />You approve each transaction in your wallet.</footer>
        </>}
      </dialog>
    </>
  );
}
