import React, { useEffect, useState, useRef } from 'react';
import { inventoryPlan, readLaunchInventory } from '../mainnet/launch-inventory.mjs';
import { loadInventorySetup, reserveMint, mintBackup, saveInventorySetup } from './inventory-mint.mjs';
import { inspectRecord } from './record-view.mjs';
import { connectBitcoin } from './wallet-session.mjs';

export function LaunchInventory({ draft, presetActive, onVerified }) {
  const id = draft.fundingId;
  const recoveryInput = useRef(null);
  const [record, setRecord] = useState(null),
    [controller, setController] = useState(''),
    [outpoint, setOutpoint] = useState('');
  const [busy, setBusy] = useState(''),
    [error, setError] = useState(''),
    [proof, setProof] = useState(null),
    [plan, setPlan] = useState(null);
  useEffect(() => {
    let live = true;
    loadInventorySetup(id)
      .then((value) => {
        if (live && value) {
          setRecord(value);
          setController(value.controller || '');
          setOutpoint(value.outpoint || '');
        }
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [id]);
  async function task(title, fn) {
    setBusy(title);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  }
  function invalidate() {
    setProof(null);
    onVerified(null);
  }
  function useMint(backup = null) {
    return task('Opening mint', async () => {
      const saved = await reserveMint(id, backup);
      setRecord(saved);
    });
  }
  async function prepare() {
    invalidate();
    const p = inventoryPlan(record.mint, controller.trim());
    setPlan(p);
    await saveInventorySetup(id, record.mint, { controller: p.address });
  }
  async function verify() {
    invalidate();
    const p = inventoryPlan(record.mint, controller.trim());
    const pointer = outpoint
      .trim()
      .toLowerCase()
      .replace(/^(\w{64})$/, '$1:0');
    const expected = { mint: record.mint, bitcoinInventory: pointer };
    await saveInventorySetup(id, record.mint, { controller: p.address, outpoint: pointer });
    const observed = await readLaunchInventory(expected, { requireUnspent: true });
    if (observed.ownerScript !== p.ownerScript)
      throw Error('The funded Bitcoin output has a different controller.');
    setProof(observed);
    setOutpoint(pointer);
    onVerified({
      bitcoinInventory: pointer,
      inventoryMint: record.mint,
      bitcoinInventoryCheckpoint: observed.checkpointHash,
      inventoryController: p.address,
    });
  }
  return (
    <section className="ls-inventory" aria-label="Bitcoin trading inventory">
      <h3>Bitcoin trading inventory</h3>
      <p>
        Reserve the token mint, then bind its 500M Bitcoin units to a Bitcoin address you control. Allow six
        Bitcoin confirmations before signing the Solana launch.
      </p>
      {!presetActive && (
        <p className="ls-status">
          You can reserve the mint now. Wait until launches open at your chosen fee before funding the Bitcoin output.
        </p>
      )}
      {!record ? (
        <div className="ls-inventory-actions">
          <button type="button" className="btn secondary" disabled={!!busy} onClick={() => useMint()}>
            Reserve token mint
          </button>
          <label>
            Restore private mint backup
            <input
              type="file"
              accept=".json"
              disabled={!!busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file)
                  task('Restoring mint', async () => {
                    if (file.size > 4096) throw Error('Choose a Satfold private future-mint backup.');
                    setRecord(await reserveMint(id, JSON.parse(await file.text())));
                  });
              }}
            />
          </label>
          <details>
            <summary>Paste a saved mint key</summary>
            <label>Private backup JSON<textarea ref={recoveryInput} maxLength={4096} autoComplete="off" spellCheck={false}/></label>
            <button type="button" className="ls-text" disabled={!!busy} onClick={() => task('Restoring mint', async () => {
              const raw = recoveryInput.current.value;
              recoveryInput.current.value = '';
              setRecord(await reserveMint(id, JSON.parse(raw)));
            })}>Restore mint</button>
          </details>
        </div>
      ) : (
        <>
          <dl className="ls-review-lines">
            <div>
              <dt>Reserved Solana mint</dt>
              <dd>
                <code>{record.mint}</code>
              </dd>
            </div>
          </dl>
          <button
            type="button"
            className="ls-text"
            disabled={!!busy}
            onClick={() =>
              task('Saving backup', async () => {
                const stored = await inspectRecord('Private mint backup', await mintBackup(id, record.mint), { privateBackup: true });
                if (!stored) return;
                setRecord(await saveInventorySetup(id, record.mint, { backedUp: true }));
              })
            }
          >
            Back up mint key
          </button>
          <small>The browser encrypts its local copy. Keep a second copy in private storage.</small>
          {record.backedUp && (
            <fieldset disabled={!!busy}>
              <label>
                Inventory controller address
                <input
                  value={controller}
                  onChange={(e) => {
                    setController(e.target.value);
                    setPlan(null);
                    invalidate();
                  }}
                  placeholder="bc1q… or bc1p…"
                  spellCheck={false}
                />
              </label>
              <div className="ls-inventory-actions">
                <button
                  type="button"
                  className="ls-text"
                  onClick={() =>
                    task('Connecting Bitcoin', async () => {
                      const wallet = await connectBitcoin();
                      setController(wallet.address);
                      setPlan(null);
                      invalidate();
                    })
                  }
                >
                  Use connected Bitcoin wallet
                </button>
                <button
                  type="button"
                  className="btn secondary"
                  onClick={() => task('Preparing instructions', prepare)}
                >
                  Prepare anchor instructions
                </button>
              </div>
              {plan && (
                <details open>
                  <summary>Fund the Bitcoin inventory anchor</summary>
                  <p>
                    The local helper builds an unsigned PSBT in Bitcoin Core. Choose a funding wallet and fee
                    rate, review the two outputs, then sign and broadcast from that wallet.
                  </p>
                  <pre>
                    node scripts/prepare-inventory.mjs --mint {plan.mint} --controller {plan.address} --wallet
                    YOUR_WALLET --fee-rate SAT_PER_VBYTE
                  </pre>
                  <button
                    type="button"
                    className="ls-text"
                    onClick={() => inspectRecord('Bitcoin inventory anchor', plan)}
                  >
                    Inspect anchor plan
                  </button>
                  <a className="ls-text" href="https://github.com/andredco/satfold/blob/main/docs/inventory-setup.md" target="_blank" rel="noreferrer">
                    Bitcoin Core signing guide ↗
                  </a>
                </details>
              )}
              <label>
                Bitcoin anchor transaction
                <input
                  value={outpoint}
                  onChange={(e) => {
                    setOutpoint(e.target.value);
                    invalidate();
                  }}
                  placeholder="Transaction ID or txid:0"
                  maxLength={66}
                  spellCheck={false}
                />
              </label>
              <button
                type="button"
                className="btn secondary"
                onClick={() => task('Checking Bitcoin proof', verify)}
              >
                Verify Bitcoin inventory
              </button>
            </fieldset>
          )}
        </>
      )}
      {busy && <p role="status">{busy}…</p>}
      {proof && (
        <p className="ls-success">
          500M units verified · {proof.confirmations} confirmations{' '}
          <a
            href={'https://mempool.space/tx/' + proof.outpoint.slice(0, 64)}
            target="_blank"
            rel="noreferrer"
          >
            View Bitcoin transaction ↗
          </a>
        </p>
      )}
      {error && (
        <p className="ls-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
