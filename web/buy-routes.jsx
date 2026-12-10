import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { POOL_WBTC, buyAccess } from '../mainnet/buy-routes.mjs';
import { connectSolana, getWalletSnapshot, subscribeWallet } from './wallet-session.mjs';
import { decimal, Export, useLookup } from './proof-controls.jsx';
import { AmountField, SummaryRows, saved, exclusive } from './trade-controls.jsx';
import { BitcoinFunding } from './bitcoin-payment.jsx';
import './buy-routes.css';

const native = () => import('../mainnet/native-trade.mjs');
function signedSol(raw) {
  const n = BigInt(raw);
  return (n < 0n ? '−' : '+') + decimal(n < 0n ? -n : n, 9) + ' SOL';
}
const display = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 8 });
function SolTrade({ entry, direction, access, initialAmount, owner }) {
  const buying = direction === 'buy',
    out = buying ? entry.symbol : 'SOL',
    input = buying ? 'SOL' : entry.symbol,
    places = buying ? entry.decimals : 9;
  const [amount, setAmount] = useState(initialAmount || ''),
    [version, setVersion] = useState(0);
  const [receipt, setReceipt] = useState(null);
  const status = useLookup(),
    key = 'satfold:trade:v1:' + entry.mint + ':' + owner;
  useEffect(() => {
    setReceipt(saved(key));
    const changed = (e) => {
      if (e.key === key) setReceipt(saved(key));
    };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, [key]);
  const store = (r) => {
    localStorage.setItem(key, JSON.stringify(r));
    setReceipt(r);
  };
  const finalized = ['finalized', 'expired', 'failed'].includes(status.value?.status);
  function inspect(retry = false) {
    status.run(async (signal) => {
      const api = await native();
      if (retry) await api.retryNativeTrade(receipt, signal);
      return api.checkNativeTrade(receipt, signal);
    });
  }
  useEffect(() => {
    if (receipt) inspect();
  }, [receipt?.signature]);
  useEffect(() => {
    if (!receipt || finalized) return;
    const timer = setInterval(() => inspect(), 15000);
    return () => clearInterval(timer);
  }, [receipt?.signature, finalized]);
  const done = () => {
    if (!finalized || saved(key)?.signature !== receipt.signature) return;
    localStorage.removeItem(key);
    setReceipt(null);
    setVersion((v) => v + 1);
  };
  if (receipt) {
    const receivedSymbol = receipt.direction === 'buy' ? entry.symbol : 'SOL';
    return (
      <section className="buy-trade-receipt" aria-live="polite">
        <h3>Signed {receipt.direction}</h3>
        <p>
          {status.busy
            ? 'Checking finality…'
            : status.value?.status === 'finalized'
              ? 'Finalized on Solana'
              : status.value?.status === 'expired'
                ? 'Expired without execution'
                : status.value?.status === 'failed'
                  ? 'Failed on-chain'
                  : 'Waiting for confirmation'}
        </p>
        {status.value?.receivedRaw && (
          <SummaryRows
            rows={[
              [
                'Delivered',
                decimal(status.value.receivedRaw, receipt.direction === 'buy' ? entry.decimals : 9) +
                  ' ' +
                  receivedSymbol,
              ],
              [
                'Wallet SOL change',
                status.value.walletDeltaLamports == null ? null : signedSol(status.value.walletDeltaLamports),
              ],
              ['Finalized slot', status.value.slot.toLocaleString('en-US')],
            ]}
          />
        )}
        <a target="_blank" rel="noreferrer" href={'https://explorer.solana.com/tx/' + receipt.signature}>
          Transaction ↗
        </a>
        <Export file="satfold-trade-receipt.json" data={receipt}>
          Save receipt ↓
        </Export>
        <p>Check this signature before placing another order.</p>
        {finalized ? (
          <button type="button" onClick={done}>
            Start another trade
          </button>
        ) : (
          <>
            <button type="button" disabled={status.busy} onClick={() => inspect()}>
              Refresh status
            </button>
            <button type="button" disabled={status.busy} onClick={() => inspect(true)}>
              Resubmit same transaction
            </button>
          </>
        )}
        {status.error && <p role="alert">{status.error}</p>}
      </section>
    );
  }
  return (
    <>
      <AmountField
        label={buying ? 'You pay' : 'You sell'}
        value={amount}
        onChange={setAmount}
        unit={input}
        disabled={access === 'closed'}
      />
      <div className="buy-journey">
        <span>{input}</span>
        <b>→</b>
        <span>WBTC</span>
        <b>→</b>
        <span>{out} on Solana</span>
      </div>
      <OrderReview
        key={JSON.stringify([amount, direction, version])}
        {...{ amount, entry, direction, owner, access, store, storageKey: key, places, out }}
      />
    </>
  );
}
function OrderReview({ amount, entry, direction, owner, access, store, storageKey, places, out }) {
  const job = useLookup(),
    sendJob = useLookup(),
    wallet = useRef(null),
    lock = useRef(false),
    [consumed, setConsumed] = useState(false);
  const r = job.value?.owner && job.value.owner !== owner ? null : job.value,
    reviewed = r?.kind === 'pool-trade',
    buy = direction === 'buy';
  const format = (raw, dp, unit) => decimal(raw, dp) + ' ' + unit;
  function quote(signing = false) {
    if (lock.current) return;
    setConsumed(false);
    job.run(async (signal) => {
      const api = await native(),
        args = { direction, amount, signal };
      if (!signing) return api.indicativeTrade({ ...args, entry });
      if (access !== 'trade') throw Error('Wallet checkout requires a verified registration.');
      const w = await connectSolana();
      signal.throwIfAborted();
      wallet.current = w;
      return api.reviewNativeTrade({ ...args, id: entry.id, owner: w.publicKey.toBase58() });
    });
  }
  async function sign() {
    if (lock.current || consumed || !reviewed || access !== 'trade') return;
    lock.current = true;
    setConsumed(true);
    await sendJob.run(async () =>
      exclusive(storageKey, async () => {
        if (owner !== r.owner || getWalletSnapshot().solana?.address !== r.owner)
          throw Error('Reconnect the reviewed wallet.');
        if (saved(storageKey))
          throw Error('A previous order already has a signed receipt. Check its status first.');
        return (await native()).executeNativeTrade(r, wallet.current, store);
      }),
    );
    lock.current = false;
  }
  return (
    <>
      <p className="buy-note">
        {access === 'preview'
          ? 'External market example. Explore current quotes. Wallet trading opens on verified launches.'
          : access === 'closed'
            ? 'Trading opens after launch verification.'
            : 'Conversion and pool trade settle together. Any extra WBTC stays in your wallet.'}
      </p>
      {r && (
        <div className="buy-result" aria-live="polite">
          <small>{reviewed ? 'Simulated delivery' : 'Estimated delivery'}</small>
          <strong>
            {display.format(Number(decimal(r.receivedRaw || r.quotedOutRaw, places)))} <span>{out}</span>
          </strong>
          <SummaryRows
            rows={[
              ['Minimum delivery', format(r.minimumOutRaw, places, out)],
              ['Pool', r.venue],
              ['WBTC routed', format(r.wbtcRaw, 8, 'WBTC')],
              [
                'Pool fee included',
                format(
                  r.curveFeeRaw,
                  r.curveFeeMint === POOL_WBTC ? 8 : entry.decimals,
                  r.curveFeeMint === POOL_WBTC ? 'WBTC' : entry.symbol,
                ),
              ],
              [
                'Pool price vs spot, incl. fee',
                r.poolPriceChangePct == null
                  ? null
                  : r.poolPriceChangePct.toLocaleString('en-US', { maximumFractionDigits: 3 }) + '%',
              ],
              ['Slippage per leg', '0.5%'],
              ['Network fee', reviewed ? format(r.networkFeeLamports, 9, 'SOL') : null],
              ['Account rent', reviewed ? format(r.rentLamports, 9, 'SOL') : null],
              [
                'Total wallet SOL change',
                reviewed && r.solDebitLamports != null ? signedSol(-BigInt(r.solDebitLamports)) : null,
              ],
              ['WBTC surplus', reviewed ? format(r.wbtcSurplus, 8, 'WBTC') : null],
              ['Simulation slot', reviewed ? r.slot.toLocaleString('en-US') : null],
            ]}
          />
          {r.marketPool && (
            <a
              className="mn-link"
              target="_blank"
              rel="noreferrer"
              href={'https://explorer.solana.com/address/' + r.marketPool}
            >
              Inspect pool ↗
            </a>
          )}
          <Export file={reviewed ? 'satfold-unsigned-trade.json' : 'satfold-trade-quote.json'} data={r}>
            Download {reviewed ? 'simulation' : 'quote'} ↓
          </Export>
        </div>
      )}
      {(job.error || sendJob.error) && (
        <p className="buy-note" role="alert">
          {job.error || sendJob.error}
        </p>
      )}
      {!reviewed && (
        <button
          type="button"
          className="buy-cta"
          disabled={!amount || job.busy || access === 'closed'}
          onClick={() => quote(Boolean(r && access === 'trade'))}
        >
          {job.busy
            ? 'Checking route…'
            : r && access === 'trade'
              ? owner
                ? 'Review transaction'
                : 'Connect Solana wallet'
              : r
                ? 'Refresh quote'
                : 'Get quote'}
        </button>
      )}
      {reviewed && (
        <button
          type="button"
          className="buy-cta"
          disabled={sendJob.busy || job.busy}
          onClick={consumed ? () => quote(true) : sign}
        >
          {sendJob.busy
            ? 'Awaiting wallet…'
            : consumed
              ? 'Review a fresh transaction'
              : buy
                ? 'Sign purchase'
                : 'Sign sale'}
        </button>
      )}
    </>
  );
}
export function BuyRoutes({ entry, market, verified, quoteOnly }) {
  const [direction, setDirection] = useState('buy'),
    [source, setSource] = useState('SOL'),
    [funded, setFunded] = useState('');
  const wallets = useSyncExternalStore(subscribeWallet, getWalletSnapshot, getWalletSnapshot);
  const access = buyAccess({ mint: entry.mint, decimals: market.baseDecimals, verified, quoteOnly });
  const pricedEntry = quoteOnly
    ? { ...entry, config: market.config, configHash: market.configHash, decimals: market.baseDecimals }
    : entry;
  return (
    <section className="buy-panel" aria-label={'Trade ' + entry.symbol}>
      <div className="buy-head">
        <h2>Trade {entry.symbol}</h2>
        <span>{access === 'preview' ? 'Quote preview' : 'Receive on Solana'}</span>
      </div>
      <div className="buy-direction" role="group" aria-label="Trade direction">
        {['buy', 'sell'].map((d) => (
          <button
            key={d}
            type="button"
            aria-pressed={direction === d}
            onClick={() => {
              setDirection(d);
              setSource('SOL');
              setFunded('');
            }}
          >
            {d === 'buy' ? 'Buy' : 'Sell'}
          </button>
        ))}
      </div>
      {direction === 'buy' && (
        <div className="buy-asset-switch" role="group" aria-label="Funding currency">
          {['SOL', 'BTC'].map((s) => (
            <button key={s} type="button" aria-pressed={source === s} onClick={() => setSource(s)}>
              <span className={'buy-coin buy-' + s.toLowerCase()} aria-hidden="true">
                {s === 'SOL' ? '≋' : '₿'}
              </span>
              {s === 'SOL' ? 'Pay with SOL' : 'Fund with Bitcoin'}
            </button>
          ))}
        </div>
      )}
      {source === 'BTC' && direction === 'buy' ? (
        <BitcoinFunding
          entry={entry}
          access={access}
          wallets={wallets}
          onFunded={(amount) => {
            setFunded(amount);
            setSource('SOL');
          }}
        />
      ) : (
        <SolTrade
          key={[entry.mint, direction, funded].join('/')}
          entry={pricedEntry}
          direction={direction}
          access={access}
          initialAmount={funded}
          owner={wallets.solana?.address || ''}
        />
      )}
    </section>
  );
}
