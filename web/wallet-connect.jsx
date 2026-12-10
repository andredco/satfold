import React, { useEffect, useRef, useSyncExternalStore } from 'react';
import {
  chooseWallet,
  closeWalletPicker,
  disconnectWallet,
  discoverWallets,
  getWalletSnapshot,
  isWalletRequest,
  openWalletPicker,
  selectWalletChain,
  subscribeWallet,
  walletOptions,
} from './wallet-session.mjs';
import './wallet-connect.css';

const short = (s) => s.slice(0, 4) + '…' + s.slice(-4);
const names = { solana: 'Solana', bitcoin: 'Bitcoin' };
function WalletIcon() {
  return (
    <svg
      aria-hidden="true"
      width="17"
      height="17"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
    >
      <path d="M16 5.7 14.7 3 4.2 5.5A2 2 0 0 0 3 7.3v7.6c0 .9.8 1.6 1.7 1.6h10.8c.9 0 1.5-.7 1.5-1.6V7.2c0-.8-.6-1.5-1.5-1.5H4.3" />
      <path d="M17 9h-3a1.7 1.7 0 1 0 0 3.4h3" />
    </svg>
  );
}
export function WalletConnect() {
  const state = useSyncExternalStore(subscribeWallet, getWalletSnapshot);
  const dialog = useRef(null);
  const { picker } = state;
  useEffect(() => {
    discoverWallets();
  }, []);
  useEffect(() => {
    if (picker && !dialog.current.open) dialog.current.showModal();
    if (!picker && dialog.current.open) dialog.current.close();
  }, [Boolean(picker)]);
  const connected = state.solana || state.bitcoin;
  const network = picker?.chain || 'solana';
  const current = state[network];
  const choices = picker ? walletOptions(network) : [];
  return (
    <>
      <button
        type="button"
        className="sf-wallet-trigger"
        aria-haspopup="dialog"
        title={connected ? 'Manage connected wallets' : 'Connect a wallet'}
        onClick={() => openWalletPicker(connected && !state.solana ? 'bitcoin' : 'solana')}
      >
        <WalletIcon />
        <span className="sf-wallet-full">{connected ? short(connected.address) : 'Connect wallet'}</span>
        <span className="sf-wallet-small">{connected ? 'Wallets' : 'Connect'}</span>
      </button>
      <dialog
        className="sf-wallet-dialog"
        ref={dialog}
        aria-labelledby="sf-wallet-title"
        onCancel={(e) => {
          e.preventDefault();
          closeWalletPicker();
        }}
        onClick={(e) => {
          if (e.target === dialog.current) {
            const r = dialog.current.getBoundingClientRect();
            if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
              closeWalletPicker();
          }
        }}
      >
        <div className="sf-wallet-dialog-head">
          <h2 id="sf-wallet-title">Your wallets</h2>
          <button
            type="button"
            className="sf-wallet-close"
            aria-label="Close wallets"
            onClick={closeWalletPicker}
          >
            ×
          </button>
        </div>
        <div className="sf-wallet-chains" role="group" aria-label="Wallet network">
          {Object.entries(names).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={id === network}
              disabled={picker?.busy || (isWalletRequest() && id !== network)}
              data-chain={id}
              onClick={() => selectWalletChain(id)}
            >
              {label}
              {state[id] && ' ✓'}
            </button>
          ))}
        </div>
        {current ? (
          <div className="sf-wallet-account">
            <span>
              {current.name} · {names[network]} mainnet
            </span>
            <strong>{current.address}</strong>
            <button type="button" onClick={() => disconnectWallet(network).catch(() => {})}>
              Disconnect wallet
            </button>
          </div>
        ) : (
          <>
            <p>
              {network === 'solana'
                ? 'Connect the wallet that will hold your tokens and approve SOL trades.'
                : 'Connect a Bitcoin mainnet account. UniSat and compatible MetaMask versions can sign native token orders here.'}
            </p>
            <div className="sf-wallet-options">
              {choices.map((choice, i) => (
                <button
                  key={choice.kind + choice.name + i}
                  type="button"
                  disabled={picker?.busy}
                  onClick={() => chooseWallet(choice)}
                >
                  <span>{choice.name}</span>
                  <span aria-hidden="true">↗</span>
                </button>
              ))}
            </div>
            {!choices.length && (
              <div className="sf-wallet-none">
                <strong>No {names[network]} wallet detected</strong>
                <p>
                  {network === 'solana'
                    ? 'Open Satfold in a Wallet Standard browser or install a Solana wallet such as Phantom.'
                    : 'Open Satfold in a browser with UniSat or a Bitcoin-enabled MetaMask extension.'}
                </p>
                <a
                  href={network === 'solana' ? 'https://phantom.com/download' : 'https://unisat.io/download'}
                  rel="noreferrer"
                  target="_blank"
                >
                  {network === 'solana' ? 'Get Phantom' : 'Get UniSat'} ↗
                </a>
              </div>
            )}
          </>
        )}
        {picker?.busy && <p role="status">Approve the connection in your wallet…</p>}
        {picker?.error && (
          <p className="sf-wallet-error" role="alert">
            {picker.error}
          </p>
        )}
      </dialog>
    </>
  );
}
