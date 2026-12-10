import React, { useEffect, useRef, useState } from 'react';
import { connectBitcoin, connectSolana, getWalletSnapshot } from './wallet-session.mjs';
import { decimal, Export, useLookup } from './proof-controls.jsx';
import { AmountField, SummaryRows, saved, exclusive } from './trade-controls.jsx';

const funding = () => import('../mainnet/bitcoin-payment.mjs');
const short = (s) => s.slice(0, 6) + '…' + s.slice(-6);
function BtcReceipt({ entry, receipt, store, onFunded, storageKey, onClose }) {
  const proof = useLookup(),
    status = useLookup(),
    pay = useLookup(),
    lock = useRef(false),
    [, tick] = useState(0);
  function refresh() {
    status.run(async (signal) => (await funding()).bitcoinFundingStatus(receipt, signal));
  }
  useEffect(() => {
    refresh();
    const timer = setInterval(() => {
      tick((n) => n + 1);
      refresh();
    }, 30000);
    return () => clearInterval(timer);
  }, [receipt.quoteId]);
  const safe = status.value?.safeToPay && !receipt.started && Date.now() < receipt.deadline;
  const done = ['REFUNDED', 'FAILED'].includes(status.value?.state),
    received = status.value?.receivedRaw;
  async function send() {
    if (lock.current || !safe) return;
    lock.current = true;
    await pay.run(async (signal) =>
      exclusive(storageKey, async () => {
        if (saved(storageKey)?.quoteId !== receipt.quoteId || saved(storageKey)?.started)
          throw Error('This funding request has already been opened for payment.');
        const w = await connectBitcoin();
        if (w.address !== receipt.refundAddress || getWalletSnapshot().solana?.address !== receipt.recipient)
          throw Error('Reconnect the wallets used to request this transfer.');
        const fresh = await (await funding()).bitcoinFundingStatus(receipt, signal);
        if (!fresh.safeToPay) throw Error('Payment is no longer available. Check the provider status.');
        // Wallet submission can succeed even if the transport disconnects. Save the attempt first.
        let pending = { ...receipt, started: Date.now() };
        store(pending);
        if (w.sendBitcoin) {
          const txid = await w.sendBitcoin(receipt.depositAddress, Number(receipt.amountRaw));
          if (!/^[a-f0-9]{64}$/i.test(txid))
            throw Error('Wallet returned without a Bitcoin transaction ID. Check your wallet history.');
          store({ ...pending, txid });
        } else {
          const link = document.createElement('a');
          link.href = 'bitcoin:' + receipt.depositAddress + '?amount=' + decimal(receipt.amountRaw, 8);
          link.click();
        }
        refresh();
      }),
    );
    lock.current = false;
  }
  return (
    <div className="buy-trade-receipt">
      <h3>Bitcoin funding request</h3>
      <SummaryRows
        rows={[
          ['Provider', 'NEAR Intents 1Click'],
          ['Send exactly', decimal(receipt.amountRaw, 8) + ' BTC'],
          ['Receive at least', decimal(receipt.minimumRaw, 9) + ' SOL'],
          ['Solana recipient', short(receipt.recipient)],
          ['Bitcoin refund wallet', short(receipt.refundAddress)],
          [
            'Provider-reported refund',
            status.value?.refundRaw ? decimal(status.value.refundRaw, 8) + ' BTC' : null,
          ],
          ['Refund reason', status.value?.refundReason || null],
          ['Pay before', new Date(receipt.deadline).toLocaleTimeString()],
          ['Provider status', status.value?.state?.toLowerCase().replaceAll('_', ' ') || 'Checking…'],
        ]}
      />
      {safe && (
        <>
          <p className="buy-funding-address">{receipt.depositAddress}</p>
          <button type="button" className="buy-cta" onClick={send} disabled={pay.busy}>
            {pay.busy ? 'Opening wallet…' : 'Pay exact BTC amount'}
          </button>
        </>
      )}
      {(receipt.txid || status.value?.sourceTx) && (
        <div>
          <button
            type="button"
            disabled={proof.busy}
            onClick={() =>
              proof.run(async (signal) =>
                (await funding()).bitcoinFundingPaymentProof(
                  receipt,
                  receipt.txid || status.value.sourceTx,
                  signal,
                ),
              )
            }
          >
            {proof.busy ? 'Checking Bitcoin…' : 'Verify Bitcoin payment'}
          </button>
          {proof.value && (
            <>
              <p className="buy-note">
                {decimal(proof.value.amountRaw, 8)} BTC paid to the signed address ·{' '}
                {proof.value.merkleVerified
                  ? proof.value.confirmations + ' confirmations · inclusion verified'
                  : 'awaiting block inclusion'}
              </p>
              <Export file="satfold-btc-payment-proof.json" data={proof.value}>
                Save payment proof ↓
              </Export>
            </>
          )}
          {proof.error && (
            <p role="alert" className="buy-note">
              {proof.error}
            </p>
          )}
        </div>
      )}
      {receipt.started && !received && !done && (
        <p className="buy-note">
          Payment was opened. Check your Bitcoin wallet history and this request before sending any further
          funds.
        </p>
      )}
      {(receipt.txid || status.value?.sourceTx) && (
        <a
          href={'https://mempool.space/tx/' + (receipt.txid || status.value.sourceTx)}
          target="_blank"
          rel="noreferrer"
        >
          Bitcoin payment ↗
        </a>
      )}
      {received && (
        <>
          <p className="buy-note">
            {decimal(received, 9)} SOL delivered to your wallet. Review a fresh {entry.symbol} quote using
            your available balance.
          </p>
          {status.value.destinationTx.map((h) => (
            <a key={h} href={'https://explorer.solana.com/tx/' + h} target="_blank" rel="noreferrer">
              Solana delivery ↗{' '}
            </a>
          ))}
          <button
            className="buy-cta"
            onClick={() =>
              onFunded(BigInt(received) > 5000000n ? decimal(BigInt(received) - 5000000n, 9) : '')
            }
            type="button"
          >
            Continue to {entry.symbol} purchase
          </button>
          <p className="buy-note">
            The purchase starts with up to 0.005 SOL reserved for fees and account rent. You can edit the
            amount.
          </p>
        </>
      )}
      <button type="button" onClick={refresh} disabled={status.busy}>
        Refresh status
      </button>
      <Export file="satfold-bitcoin-funding.json" data={receipt}>
        Download request ↓
      </Export>
      {(received || done || (!receipt.started && Date.now() >= receipt.deadline)) && (
        <button type="button" onClick={onClose}>
          Archive request
        </button>
      )}
      {(status.error || pay.error) && (
        <p className="buy-note" role="alert">
          {pay.error || status.error}
        </p>
      )}
    </div>
  );
}
export function BitcoinFunding({ entry, access, wallets, onFunded }) {
  const [amount, setAmount] = useState(''),
    [receipt, setReceipt] = useState(null),
    [quoted, setQuoted] = useState(null),
    job = useLookup();
  const storageKey = 'satfold:btc-fund:v1:' + entry.mint + ':' + (wallets.solana?.address || '');
  useEffect(() => {
    setReceipt(saved(storageKey));
    setQuoted(null);
    const update = (e) => {
      if (e.key === storageKey) setReceipt(saved(storageKey));
    };
    window.addEventListener('storage', update);
    return () => window.removeEventListener('storage', update);
  }, [storageKey, wallets.bitcoin?.address]);
  function store(r) {
    const key = 'satfold:btc-fund:v1:' + entry.mint + ':' + r.recipient;
    localStorage.setItem(key, JSON.stringify(r));
    setReceipt(r);
  }
  async function request(payable) {
    setQuoted(null);
    return job.run(async (signal) => {
      const { amountUnits } = await import('../mainnet/sol-conversion.mjs'),
        amountRaw = amountUnits(amount, 8);
      if (access !== 'trade')
        throw Error('Payable Bitcoin funding requests require a verified Satfold launch.');
      const sol = await connectSolana(),
        bitcoin = await connectBitcoin();
      signal.throwIfAborted();
      const api = await funding(),
        params = { amountRaw, refundAddress: bitcoin.address, recipient: sol.publicKey.toBase58(), signal };
      const key = 'satfold:btc-fund:v1:' + entry.mint + ':' + params.recipient;
      if (payable) {
        await exclusive(key, async () => {
          if (saved(key)) throw Error('A funding request already exists for this wallet.');
          const r = await api.quoteBitcoinFunding({ ...params, dryRun: false });
          const state = await api.bitcoinFundingStatus(r, signal);
          if (!state.safeToPay) throw Error('The provider did not confirm the payment address.');
          signal.throwIfAborted();
          store(r);
        });
      } else {
        const r = await api.quoteBitcoinFunding(params);
        signal.throwIfAborted();
        setQuoted(r);
      }
    });
  }
  if (receipt)
    return (
      <BtcReceipt
        key={receipt.quoteId}
        {...{ entry, receipt, store, onFunded, storageKey }}
        onClose={() => {
          localStorage.setItem(storageKey + ':' + receipt.quoteId, JSON.stringify(receipt));
          localStorage.removeItem(storageKey);
          setReceipt(null);
        }}
      />
    );
  const valid =
    quoted &&
    quoted.request.recipient === wallets.solana?.address &&
    quoted.request.refundTo === wallets.bitcoin?.address &&
    Date.now() < quoted.deadline;
  return (
    <>
      <div className="buy-journey">
        <span>BTC on Bitcoin</span>
        <b>→</b>
        <span>SOL in your wallet</span>
        <b>→</b>
        <span>{entry.symbol} on Solana</span>
      </div>
      <p className="buy-note">
        1Click converts BTC to SOL first. After delivery, approve the pool purchase at its current price. The
        purchased tokens live in your Solana wallet.
      </p>
      {access !== 'trade' ? (
        <p className="buy-note">Wallet funding opens on verified Satfold launches.</p>
      ) : (
        <>
          <AmountField
            label="Bitcoin funding amount"
            value={amount}
            onChange={(v) => {
              setAmount(v);
              setQuoted(null);
            }}
            disabled={job.busy}
            unit="BTC"
          />
          {valid && (
            <div className="buy-result">
              <small>
                {quoted.authenticated ? 'Provider estimate' : 'Indicative estimate · unauthenticated'}
              </small>
              <strong>
                {decimal(quoted.receivedRaw, 9)} <span>SOL</span>
              </strong>
              <SummaryRows
                rows={[
                  ['Minimum funding', decimal(quoted.minimumRaw, 9) + ' SOL'],
                  [
                    'Delivery estimate',
                    quoted.timeEstimate ? Math.ceil(quoted.timeEstimate / 60) + ' min' : null,
                  ],
                  [
                    'Provider withdrawal fee',
                    quoted.withdrawFee ? decimal(quoted.withdrawFee, 9) + ' SOL' : null,
                  ],
                  ['Possible refund fee', quoted.refundFee ? decimal(quoted.refundFee, 8) + ' BTC' : null],
                  ['Miner fee', 'Shown by Bitcoin wallet'],
                ]}
              />
            </div>
          )}
          <button
            className="buy-cta"
            type="button"
            disabled={!amount || job.busy}
            onClick={() => request(Boolean(valid))}
          >
            {job.busy
              ? 'Checking provider…'
              : valid
                ? 'Create authenticated payment request'
                : 'Quote Bitcoin funding'}
          </button>
          {job.error && (
            <p className="buy-note" role="alert">
              {job.error}
            </p>
          )}
        </>
      )}
    </>
  );
}
