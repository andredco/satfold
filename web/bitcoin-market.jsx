import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { connectBitcoin, getWalletSnapshot, subscribeWallet } from './wallet-session.mjs';
import './bitcoin-market.css';
const api = () => import('../mainnet/bitcoin-checkout.mjs');
const count = (raw, d = 6) => {
  const n = BigInt(raw),
    base = 10n ** BigInt(d),
    f = (n % base).toString().padStart(d, '0').replace(/0+$/, '');
  return (n / base).toLocaleString('en-US') + (f ? '.' + f : '');
};
const brief = (s) => s.slice(0, 8) + '…' + s.slice(-6);
function download(name, text, type = 'application/json') {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([text], { type }));
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function DeliveryTrade({ children, entry, example }) {
  const [chain, set] = useState('Solana');
  return (
    <div className="sf-trade-destination">
      <div className="sf-delivery-switch">
        <span>Receive on</span>
        <div role="group" aria-label="Token delivery network">
          {['Solana', 'Bitcoin'].map((name) => (
            <button
              key={name}
              type="button"
              data-chain={name}
              aria-pressed={name === chain}
              onClick={() => set(name)}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      {chain === 'Solana' ? children : <BitcoinMarket key={entry.id} entry={entry} example={example} />}
    </div>
  );
}
function BitcoinMarket({ entry, example }) {
  const active = entry.protocol === 'satfold/dbc-3' && !!entry.inventory && !example;
  return (
    <section className="sf-native-market">
      <div className="sf-native-head">
        <span aria-hidden="true">₿</span>
        <h2>Receive on Bitcoin</h2>
      </div>
      {active ? (
        <Trade entry={entry} />
      ) : (
        <>
          <p>
            {example
              ? 'This external Meteora market has no Satfold Bitcoin inventory.'
              : 'This launch records a Bitcoin allocation at genesis. It has no spendable Bitcoin trading inventory under the native delivery standard.'}
          </p>
          <a href="#/docs/how-it-works">How Bitcoin delivery works →</a>
        </>
      )}
    </section>
  );
}
function Trade({ entry }) {
  const accounts = useSyncExternalStore(subscribeWallet, getWalletSnapshot);
  const [btc, setBtc] = useState('0.001'),
    [offer, setOffer] = useState(null),
    [coins, setCoins] = useState([]),
    [source, setSource] = useState(''),
    [plain, setPlain] = useState(false);
  const [order, setOrder] = useState(null),
    [role, setRole] = useState('buyer'),
    [signed, setSigned] = useState(null),
    [open, setOpen] = useState([]),
    [status, setStatus] = useState(''),
    [err, setErr] = useState(''),
    [busy, setBusy] = useState('');
  const abort = useRef(null);
  useEffect(() => () => abort.current?.abort(), []);
  const lastAddress = useRef(accounts.bitcoin?.address);
  useEffect(() => {
    if (lastAddress.current && lastAddress.current !== accounts.bitcoin?.address) {
      abort.current?.abort();
      setOffer(null);
      setCoins([]);
      setSource('');
      setPlain(false);
      setOrder(null);
      setSigned(null);
      setBusy('');
      setStatus('The payment wallet changed. Review again.');
    }
    lastAddress.current = accounts.bitcoin?.address;
  }, [accounts.bitcoin?.address]);
  async function run(name, fn) {
    if (abort.current && !abort.current.signal.aborted) return;
    const controller = new AbortController();
    abort.current = controller;
    setBusy(name);
    setErr('');
    setStatus('');
    try {
      await fn(await api(), controller.signal);
    } catch (e) {
      if (!controller.signal.aborted) setErr(e.message || 'The Bitcoin request failed.');
    } finally {
      if (abort.current === controller) {
        abort.current = null;
        setBusy('');
      }
    }
  }
  const refresh = () =>
    run('Reading book', async (service, signal) => {
      setOpen(await service.listOrders(entry.mint, signal));
      setStatus('Order book refreshed.');
    });
  const quote = () =>
    run('Reading quote', async (service, signal) => {
      const wallet = await connectBitcoin();
      signal.throwIfAborted();
      const [q, f] = await Promise.all([
        service.readBitcoinOffer(entry, btc, signal),
        service.fundingOptions(wallet.address, signal),
      ]);
      signal.throwIfAborted();
      setOffer(q);
      setCoins(f);
      setSource('');
      setPlain(false);
      setOrder(null);
      setSigned(null);
      setRole('buyer');
    });
  async function apply(result, service) {
    if (result.raw) {
      setSigned(result);
      setStatus('Both signatures verified. Review the transaction before broadcasting.');
    } else {
      setOrder(result.order);
      await service.saveOrder(result.order);
      setStatus('Buyer-signed order published. The inventory owner can now accept it.');
    }
  }
  const restoreReceipt = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    run('Restoring receipt', async (service) => {
      if (file.size > 192 * 1024) throw Error('Choose a Bitcoin order receipt below 192 KB.');
      const data = JSON.parse(await file.text()),
        saved = data.order || data;
      if (saved.mint !== entry.mint || saved.inscriptionId !== entry.id)
        throw Error('Receipt belongs to another coin.');
      await service.saveOrder(saved);
      const raw = data.raw || data.signed;
      if (raw) await service.saveOrder(saved, raw);
      setStatus('Receipt restored. Refresh orders to inspect it.');
    });
  };
  const importSig = (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    run('Checking signature', async (service, signal) => {
      if (f.size > 200000) throw Error('Select a signed PSBT under 200 KB.');
      const b = new Uint8Array(await f.arrayBuffer());
      const text = new TextDecoder().decode(b).trim();
      const { Psbt } = await import('bitcoinjs-lib');
      const p =
        b[0] === 0x70 && b[1] === 0x73
          ? Psbt.fromBuffer(b)
          : /^[a-f0-9]+$/i.test(text)
            ? Psbt.fromHex(text)
            : Psbt.fromBase64(text);
      const ctx = await service.freshOrder(entry, order, role, signal);
      await apply(
        service.acceptOrderSignature(order, p.toBase64(), role, ctx.inventory, ctx.height),
        service,
      );
    });
  };
  return (
    <>
      <p>
        Pay native BTC for units held by your Bitcoin output. The inventory owner countersigns one transaction
        covering payment and delivery. Keep the receiving 1,000-sat output reserved for Satfold. An ordinary
        BTC spend can destroy its token balance.
      </p>
      <label>
        BTC to spend
        <input
          value={btc}
          inputMode="decimal"
          disabled={!!busy}
          onChange={(e) => {
            setBtc(e.target.value);
            setOffer(null);
            setOrder(null);
            setSigned(null);
          }}
        />
      </label>
      <button className="sf-native-cta" disabled={!!busy} onClick={quote}>
        Get Bitcoin price
      </button>
      {offer && (
        <div className="sf-native-review">
          <span>Your Bitcoin delivery</span>
          <strong>
            {count(offer.reference.amountOut)} {entry.symbol}
          </strong>
          <p>
            At Meteora slot {offer.reference.slot.toLocaleString()}. Miner fee{' '}
            {Number(offer.feeSats).toLocaleString()} sats. Your token output carries 1,000 sats.
          </p>
          {!order && (
            <>
              <label>
                BTC funding output
                <select
                  value={source}
                  onChange={(e) => {
                    setSource(e.target.value);
                    setPlain(false);
                  }}
                >
                  <option value="">Select an ordinary BTC output</option>
                  {coins.map((c) => (
                    <option key={c.outpoint} value={c.outpoint}>
                      {c.value.toLocaleString()} sats · {brief(c.outpoint)}
                    </option>
                  ))}
                </select>
              </label>
              {!coins.length && <p>This address has no confirmed funding outputs above 1,000 sats.</p>}
              <label className="sf-native-check">
                <input type="checkbox" checked={plain} onChange={(e) => setPlain(e.target.checked)} />I
                checked that this output contains only BTC and can be spent.
              </label>
              <button
                disabled={!!busy || !source || !plain}
                onClick={() =>
                  run('Preparing order', async (service, signal) => {
                    const w = await connectBitcoin();
                    setOrder(await service.buildBitcoinOrder(entry, offer, w.address, source, signal));
                  })
                }
              >
                Review Bitcoin order
              </button>
            </>
          )}
        </div>
      )}
      {order && (
        <div className="sf-native-review">
          <span>{role === 'seller' ? 'Inventory owner review' : 'Buyer review'}</span>
          <strong>
            {count(order.fill.units)} {entry.symbol}
          </strong>
          <dl>
            <dt>Seller receives</dt>
            <dd>{count(order.fill.sellerSats, 8)} BTC</dd>
            <dt>Miner fee</dt>
            <dd>{Number(order.fill.feeSats).toLocaleString()} sats</dd>
            <dt>BTC change to buyer</dt>
            <dd>{count(order.fill.buyerChangeSats, 8)} BTC</dd>
            <dt>Quote valid for signing through</dt>
            <dd>Block {order.fill.expiryHeight.toLocaleString()}</dd>
          </dl>
          <p>
            A signed order can settle after that height. Spending your funding output first cancels an
            unfilled order.
          </p>
          {!signed && (
            <>
              <button
                disabled={!!busy}
                onClick={() =>
                  run('Requesting signature', async (service, signal) => {
                    const w = await connectBitcoin();
                    const r = await service.walletSignOrder(w, entry, order, role, signal);
                    await apply(r, service);
                  })
                }
              >
                {role === 'buyer' ? 'Sign and share order' : 'Countersign order'}
              </button>
              <details>
                <summary>Use an external PSBT signer</summary>
                <p>
                  Sign only input {role === 'buyer' ? '1 (buyer)' : '0 (inventory owner)'} with all outputs
                  committed. Export the partially signed PSBT without finalizing. Importing a buyer signature
                  publishes an executable offer.
                </p>
                <button
                  onClick={() =>
                    download(
                      'satfold-reviewed.psbt',
                      Uint8Array.from(atob(order.psbtBase64), (x) => x.charCodeAt(0)),
                      'application/octet-stream',
                    )
                  }
                >
                  Download PSBT
                </button>
                <label>
                  Import signed PSBT
                  <input type="file" onChange={importSig} disabled={!!busy} />
                </label>
              </details>
            </>
          )}
          {signed && (
            <>
              <a href={'https://mempool.space/tx/' + signed.delivery.txid} rel="noreferrer" target="_blank">
                Check transaction {brief(signed.delivery.txid)} ↗
              </a>
              <button
                disabled={!!busy}
                onClick={() =>
                  run('Broadcasting', async (service, signal) => {
                    const id = await service.broadcastOrder(entry, order, signed.raw, signal);
                    setStatus('Submitted to Bitcoin. Transaction ' + id);
                  })
                }
              >
                Broadcast signed trade
              </button>
            </>
          )}
          <button
            className="sf-native-light"
            onClick={() => download('satfold-bitcoin-order.json', JSON.stringify(signed || order, null, 2))}
          >
            Save order receipt
          </button>
        </div>
      )}
      <details className="sf-native-book">
        <summary>Orders and confirmations</summary>
        <p>
          The inventory owner can review buyer-signed offers. Open a transaction to check its confirmation and
          save a copy of the order receipt.
        </p>
        <button type="button" onClick={refresh} disabled={!!busy}>
          Refresh orders
        </button>
        <label>
          Restore an order receipt
          <input type="file" accept=".json" disabled={!!busy} onChange={restoreReceipt} />
        </label>
        {open.length === 0 && <p>No orders loaded.</p>}
        {open.map((row) => (
          <div key={row.id}>
            <b>
              {count(row.order.fill.units)} {entry.symbol}
            </b>
            <span>{count(row.order.fill.sellerSats, 8)} BTC</span>
            {row.txid ? (
              <a href={'https://mempool.space/tx/' + row.txid} target="_blank" rel="noreferrer">
                Check transaction ↗
              </a>
            ) : (
              <button
                disabled={!!busy}
                onClick={() =>
                  run('Reviewing offer', async (service, signal) => {
                    await service.freshOrder(entry, row.order, 'seller', signal);
                    setRole('seller');
                    setOrder(row.order);
                    setOffer(null);
                    setSigned(null);
                  })
                }
              >
                Review as seller
              </button>
            )}
            {row.txid && (
              <button
                disabled={!!busy}
                onClick={() =>
                  run('Verifying Bitcoin delivery', async (service, signal) => {
                    const receipt = await service.checkBitcoinDelivery(entry, row.order, row.txid, signal);
                    setStatus(
                      count(receipt.delivery.units) +
                        ' ' +
                        entry.symbol +
                        ' delivered at block ' +
                        receipt.height +
                        ' · ' +
                        receipt.confirmations +
                        ' confirmations · ' +
                        (receipt.spent ? 'output subsequently spent' : 'token output unspent') +
                        '.',
                    );
                  })
                }
              >
                Verify delivery
              </button>
            )}
            {row.signed && (
              <button
                disabled={!!busy}
                onClick={() =>
                  run('Checking signed order', async (service, signal) => {
                    await service.freshOrder(entry, row.order, 'seller', signal);
                    setOrder(row.order);
                    setRole('seller');
                    setOffer(null);
                    setSigned({ order: row.order, raw: row.signed, delivery: { txid: row.txid } });
                  })
                }
              >
                Review for rebroadcast
              </button>
            )}
            <button onClick={() => download('satfold-bitcoin-sale.json', JSON.stringify(row, null, 2))}>
              Save
            </button>
          </div>
        ))}
      </details>
      {busy && <p role="status">{busy}…</p>}
      {status && <p role="status">{status}</p>}
      {err && (
        <p className="sf-native-error" role="alert">
          {err}
        </p>
      )}
      <a href="#/docs/how-it-works">How the shared price works →</a>
    </>
  );
}
