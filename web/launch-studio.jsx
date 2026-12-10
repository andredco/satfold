import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { getMainnetTemplates, isLoopback } from '../mainnet/template.mjs';
import { MAINNET_SUPPLY } from '../mainnet/preset.mjs';
import { metadataForLaunch, checkHostedMetadata } from '../mainnet/token-metadata.mjs';
import { mountMainnetIssuer, mountMainnetRecovery, hasMainnetLaunchReceipt } from './mainnet-issuer.mjs';
import {
  artworkBase64,
  blankLaunch,
  checkedArtwork,
  checkedCreatorTerms,
  checkedFields,
  downloadFile,
  restoreExport,
  storedDraft,
} from './launch-draft.mjs';
const LaunchInventory = React.lazy(() =>
  import('./launch-inventory.jsx').then((value) => ({ default: value.LaunchInventory })),
);
import { mediaStatus, PublishArtwork } from './studio-artwork.jsx';
import { decimal, useLookup } from './proof-controls.jsx';
import './launch-studio.css';

const pct = (bps) => (bps / 100).toLocaleString('en-US', { maximumFractionDigits: 2 }) + '%';
const split = new Intl.NumberFormat('en-US', { notation: 'compact' });
const qty = (key) => split.format(BigInt(MAINNET_SUPPLY[key]) / 10n ** BigInt(MAINNET_SUPPLY.decimals));
function ratesSnapshot() {
  return JSON.stringify(getMainnetTemplates().filter((t) => Number.isInteger(t.feeBps)));
}
function subscribe(fn) {
  window.addEventListener('storage', fn);
  window.addEventListener('kilnmark:template', fn);
  return () => {
    window.removeEventListener('storage', fn);
    window.removeEventListener('kilnmark:template', fn);
  };
}
const initials = (name, symbol) => (symbol.trim() || name.trim() || '').slice(0, 2).toUpperCase();
function UploadIcon() {
  return (
    <svg
      aria-hidden="true"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <circle cx="8.5" cy="9" r="1.5" />
      <path d="m4 17 5-4 3 2 4-5 5 5" />
    </svg>
  );
}
function WalletFlow({ draft, pin, recover = false }) {
  const ref = useRef(null);
  useEffect(
    () => (recover ? mountMainnetRecovery(ref.current) : mountMainnetIssuer(ref.current, draft, pin)),
    [draft, pin, recover],
  );
  return <div className="ls-wallet" ref={ref} />;
}
function CreatorFeeTerms({ pin }) {
  const { run, value, error } = useLookup();
  const read = React.useCallback(
    () =>
      run(async (signal) => {
        const { readConfigProof } = await import('./meteora-mainnet.mjs');
        const proof = await readConfigProof(pin.config, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
        });
        return checkedCreatorTerms(pin, proof);
      }),
    [run, pin],
  );
  useEffect(() => {
    read();
  }, [read]);
  if (!value)
    return (
      <p className="ls-status" role="status">
        {error ? (
          <>
            Creator share and pool creation fee are unverified.{' '}
            <button type="button" className="ls-text" onClick={read}>
              Retry mainnet check
            </button>
          </>
        ) : (
          'Checking the creator share and pool creation fee on Solana…'
        )}
      </p>
    );
  return (
    <div>
      <dl className="ls-review-lines">
        <div>
          <dt>Creator share of net bonding-curve trading fees</dt>
          <dd>{value.share}%</dd>
        </div>
        <div>
          <dt>Pool creation fee</dt>
          <dd>{decimal(value.lamports, 9)} SOL</dd>
        </div>
      </dl>
      <a
        className="ls-text"
        href={'https://explorer.solana.com/address/' + pin.config}
        target="_blank"
        rel="noreferrer"
      >
        Verified at slot {value.slot.toLocaleString('en-US')} ↗
      </a>
    </div>
  );
}
function LaunchPreview({ fields, src }) {
  const name = fields.name.trim() || 'Your token',
    symbol = fields.symbol.trim() || 'TICKER';
  return (
    <aside className="ls-preview" aria-label="Live token preview">
      <header>
        <b>
          <i />
          Live preview
        </b>
        <span>Token profile</span>
      </header>
      <div className="ls-stage">
        <div className="ls-orbits" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        <div className={'ls-art' + (src ? ' ls-art-filled' : '')}>
          {src ? (
            <img src={src} alt="Selected token artwork" />
          ) : (
            <span>{initials(fields.name, fields.symbol) || <UploadIcon />}</span>
          )}
        </div>
        <div className="ls-stage-caption">
          <strong>{name}</strong>
          <span>${symbol}</span>
        </div>
      </div>
      <div className="ls-preview-info">
        {fields.description && <p>{fields.description}</p>}
        <dl>
          <div>
            <dt>Trading pair</dt>
            <dd>{symbol} / WBTC</dd>
          </div>
          <div>
            <dt>Meteora trading fee</dt>
            <dd>{pct(fields.feeBps)}</dd>
          </div>
          {(Number(fields.firstBuySol) > 0 || Number(fields.firstBuyWbtc) > 0) && (
            <div>
              <dt>First buy</dt>
              <dd>
                {Number(fields.firstBuyWbtc) > 0
                  ? fields.firstBuyWbtc + ' WBTC'
                  : fields.firstBuySol + ' SOL'}
              </dd>
            </div>
          )}
        </dl>
        <div className="ls-supply-cap">
          <span>Fixed supply</span>
          <b>{qty('cap')}</b>
        </div>
        <div className="ls-split-line">
          <i />
          <i />
        </div>
        <div className="ls-split-caption">
          <span>
            Bitcoin <b>{qty('bitcoinAllocation')}</b>
          </span>
          <span>
            Solana <b>{qty('solanaAllocation')}</b>
          </span>
        </div>
      </div>
    </aside>
  );
}
function FeeControl({ selected, update, pins }) {
  const [typed, setTyped] = useState(String(selected / 100));
  useEffect(() => {
    setTyped(String(selected / 100));
  }, [selected]);
  const available = [...new Set(pins.map((p) => p.feeBps))];
  const choices = [
    ...new Set([25, 100, 200, 300, ...(available.length <= 6 ? available : [])].sort((a, b) => a - b)),
  ];
  return (
    <div className="ls-fee">
      <div className="ls-fee-title">
        <label htmlFor="ls-fee">Trading fee</label>
        <div className="ls-fee-input">
          <input
            aria-label="Exact trading fee percentage"
            type="number"
            step=".01"
            min=".25"
            max="3"
            required
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              const n = Number(e.target.value);
              if (n >= 0.25 && n <= 3 && !isNaN(n)) update(Math.round(n * 100));
            }}
          />
          <b>%</b>
        </div>
      </div>
      <input
        id="ls-fee"
        type="range"
        min="25"
        max="300"
        step="1"
        value={selected}
        aria-valuetext={pct(selected)}
        onChange={(e) => update(Number(e.target.value))}
      />
      <div className="ls-rate-buttons">
        {choices.map((bps) => (
          <button
            type="button"
            key={bps}
            aria-pressed={selected === bps}
            data-active={available.includes(bps) || undefined}
            onClick={() => {
              update(bps);
              setTyped(String(bps / 100));
            }}
          >
            {pct(bps)}
            {available.includes(bps) && <span> · live</span>}
          </button>
        ))}
      </div>
      {available.length > 6 && (
        <label className="ls-available">
          Active mainnet rates
          <select
            value={available.includes(selected) ? selected : ''}
            onChange={(e) => update(Number(e.target.value))}
          >
            <option value="" disabled>
              Choose an active fee
            </option>
            {available.map((bps) => (
              <option key={bps} value={bps}>
                {pct(bps)}
              </option>
            ))}
          </select>
        </label>
      )}
      <p>
        Charged on Meteora trades, from 0.25% to 3%. The active configuration sets the creator and protocol
        shares.
      </p>
    </div>
  );
}
export function LaunchStudio() {
  const rates = useSyncExternalStore(subscribe, ratesSnapshot);
  const pins = useMemo(() => JSON.parse(rates), [rates]);
  const [fields, setFields] = useState(() => ({
    ...blankLaunch,
    fundingId: crypto.randomUUID(),
    feeBps: pins[0]?.feeBps ?? blankLaunch.feeBps,
  }));
  const [art, setArt] = useState(null),
    [src, setSrc] = useState(''),
    [savedUri, setSavedUri] = useState('');
  const [inventory, setInventory] = useState(null);
  const [review, setReview] = useState(null),
    [published, setPublished] = useState(null),
    [recover, setRecover] = useState(hasMainnetLaunchReceipt);
  const [service, setService] = useState({ enabled: false }),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(''),
    [drag, setDrag] = useState(false);
  const [restored, setRestored] = useState(false),
    [saveStatus, setSaveStatus] = useState('');
  const touched = useRef(false),
    rev = useRef(0),
    upload = useRef(null),
    importFile = useRef(null),
    reviewBox = useRef(null);
  useEffect(() => {
    function openFunded(event) {
      const clean = checkedFields(event.detail);
      touched.current = true;
      rev.current++;
      setReview(null);
      setPublished(null);
      setRecover(false);
      setError('');
      setFields(clean);
      setArt(null);
      setSavedUri(event.detail.metadataUri || '');
      setSaveStatus('Funding draft restored');
    }
    window.addEventListener('satfold:funded-draft', openFunded);
    return () => window.removeEventListener('satfold:funded-draft', openFunded);
  }, []);
  useEffect(() => {
    let running = true;
    const controller = new AbortController();
    mediaStatus(controller.signal).then((v) => {
      if (running) setService(v);
    });
    storedDraft()
      .then((data) => {
        if (running && !touched.current && data?.fields) {
          const clean = Object.fromEntries(
            Object.entries(blankLaunch).map(([key, def]) => [
              key,
              typeof data.fields[key] === typeof def ? data.fields[key] : def,
            ]),
          );
          setFields({
            ...clean,
            inventoryEnabled: data.fields.inventoryEnabled === true,
            fundingId: clean.fundingId || crypto.randomUUID(),
            feeBps:
              Number.isInteger(clean.feeBps) && clean.feeBps >= 25 && clean.feeBps <= 300
                ? clean.feeBps
                : 100,
          });
          setArt(data.art || null);
          setSavedUri(data.uri || '');
          setSaveStatus('Draft restored');
        }
      })
      .catch(() => {})
      .finally(() => {
        if (running) setRestored(true);
      });
    return () => {
      running = false;
      rev.current++;
      controller.abort();
    };
  }, []);
  useEffect(() => {
    if (!restored || !touched.current) return;
    let alive = true;
    storedDraft({ fields, art, uri: savedUri })
      .then(() => {
        if (alive) setSaveStatus('Draft saved on this device');
      })
      .catch(() => {
        if (alive) setSaveStatus('Use Download draft to save a copy');
      });
    return () => {
      alive = false;
    };
  }, [fields, art, savedUri, restored]);
  useEffect(() => {
    if (!art) {
      setSrc('');
      return;
    }
    const url = URL.createObjectURL(art);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [art]);
  useEffect(() => {
    if (!review) return;
    reviewBox.current?.focus({ preventScroll: false });
    const controller = new AbortController();
    mediaStatus(controller.signal).then((status) => {
      if (!controller.signal.aborted) setService(status);
    });
    return () => controller.abort();
  }, [review]);
  const pin = pins.find((p) => p.feeBps === (review?.feeBps ?? fields.feeBps));
  const draft = useMemo(
    () =>
      review && {
        ...review,
        ...(review.inventoryEnabled && inventory),
        ...(published?.uri && { metadataUri: published.uri }),
      },
    [review, published, inventory],
  );
  function changed() {
    setInventory(null);
    touched.current = true;
    rev.current++;
    setError('');
    setReview(null);
    setPublished(null);
  }
  function edit(key, val) {
    changed();
    if (['name', 'symbol', 'website', 'description'].includes(key)) setSavedUri('');
    setFields((f) => ({ ...f, [key]: val }));
  }
  async function selectArt(file) {
    if (!file) return;
    changed();
    const version = rev.current;
    setBusy('art');
    try {
      const clean = await checkedArtwork(file);
      if (version === rev.current) {
        setArt(clean);
        setSavedUri('');
      }
    } catch (e) {
      if (version === rev.current) setError(e.message);
    } finally {
      setBusy('');
      if (upload.current) upload.current.value = '';
    }
  }
  async function loadFile(file) {
    if (!file) return;
    changed();
    const version = rev.current;
    setBusy('import');
    try {
      const data = await restoreExport(file);
      if (version === rev.current) {
        setFields(data.fields);
        setArt(data.art);
        setSavedUri(data.uri);
      }
    } catch (e) {
      if (version === rev.current) setError(e.message);
    } finally {
      setBusy('');
      if (importFile.current) importFile.current.value = '';
    }
  }
  async function downloadDraft() {
    try {
      const clean = checkedFields(fields);
      downloadFile(clean.symbol.toLowerCase() + '-launch-draft.json', {
        network: 'mainnet',
        stage: 'unsigned-draft',
        ...clean,
        ...MAINNET_SUPPLY,
        quoteMint: '5XZw2LKTyrfvfiskJ78AMpackRjPcyCif1WhUsPDuVqQ',
        metadataUri: savedUri || null,
        ...(art && { artwork: { name: art.name, type: art.type, base64: await artworkBase64(art) } }),
      });
    } catch (e) {
      setError(e.message);
    }
  }
  async function submit(e) {
    e.preventDefault();
    const version = ++rev.current;
    setError('');
    try {
      const checked = checkedFields(fields);
      setBusy('review');
      if (Number(checked.firstBuySol) > 0) {
        // A reload must find the same intent while its signed conversion is pending.
        await storedDraft({ fields: { ...fields, fundingId: checked.fundingId }, art, uri: savedUri });
      }
      let ready = null,
        warning = '';
      if (savedUri)
        try {
          ready = await checkHostedMetadata(savedUri, checked, art);
        } catch (e) {
          warning = e.message;
        }
      if (version !== rev.current) return;
      setPublished(ready);
      setInventory(null);
      setReview(checked);
      setError(warning);
    } catch (e) {
      if (version === rev.current) setError(e.message);
    } finally {
      setBusy('');
    }
  }
  const needsHosting = !!review && (!!art || metadataForLaunch(review).uri === null);
  const ready = !!review && (!needsHosting || !!published) && (!review.inventoryEnabled || !!inventory);
  const reviewedVersion = rev.current;
  function keepPublished(value, validated) {
    if (rev.current !== reviewedVersion) return;
    touched.current = true;
    setSavedUri(value.uri);
    if (validated) setPublished(value);
  }
  return (
    <div className="launch-studio">
      <header className="ls-heading">
        <div>
          <a className="ls-back" href="#/">
            ← Home
          </a>
          <h1>
            Create a token<span>.</span>
          </h1>
          <p>
            Give your token an identity, choose its trading fee, then review the Bitcoin and Solana launch.
          </p>
        </div>
        <button type="button" className="ls-text" onClick={() => setRecover((x) => !x)}>
          {recover ? 'Close recovery' : 'Launch recovery'} ↗
        </button>
      </header>
      {recover && (
        <div className="ls-recovery">
          <WalletFlow recover />
        </div>
      )}
      <details className="ls-mobile-preview">
        <summary>
          <span className="ls-mini-art">
            {src ? <img src={src} alt="" /> : initials(fields.name, fields.symbol) || '◎'}
          </span>
          <span>
            <b>{fields.name || 'Your token'}</b>
            <small>
              {fields.symbol || 'TICKER'} · {pct(fields.feeBps)} fee
            </small>
          </span>
          <em>Live preview</em>
        </summary>
        <LaunchPreview fields={fields} src={src} />
      </details>
      <div className="ls-columns">
        <div>
          {!review ? (
            <form className="ls-form" onSubmit={submit}>
              <div className="ls-section-head">
                <h2>Token identity</h2>
                {hasMainnetLaunchReceipt() && (
                  <button
                    className="ls-text"
                    type="button"
                    onClick={() => {
                      changed();
                      setFields({
                        ...blankLaunch,
                        fundingId: crypto.randomUUID(),
                        feeBps: pins[0]?.feeBps ?? blankLaunch.feeBps,
                      });
                      setArt(null);
                      setSavedUri('');
                      setSaveStatus('New draft');
                    }}
                  >
                    Start new draft
                  </button>
                )}
                <button
                  type="button"
                  className="ls-text"
                  disabled={!!busy}
                  onClick={() => importFile.current.click()}
                >
                  Import draft ↗
                </button>
                <input
                  type="file"
                  accept="application/json,.json"
                  hidden
                  ref={importFile}
                  onChange={(e) => loadFile(e.target.files[0])}
                />
              </div>
              <fieldset disabled={!!busy}>
                <div
                  className={'ls-uploader' + (drag ? ' is-dragging' : '')}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDrag(true);
                  }}
                  onDragLeave={() => setDrag(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDrag(false);
                    if (!busy) selectArt(e.dataTransfer.files[0]);
                  }}
                >
                  <div className="ls-upload-thumb">{src ? <img src={src} alt="" /> : <UploadIcon />}</div>
                  <div className="ls-upload-copy">
                    <b>{art?.name || 'Token artwork'}</b>
                    <small>PNG, JPEG or WebP · up to 2 MB</small>
                    <div>
                      <button
                        type="button"
                        className="ls-upload-action"
                        onClick={() => upload.current.click()}
                      >
                        {art ? 'Replace image' : 'Upload image'}
                      </button>
                      {art && (
                        <button
                          type="button"
                          className="ls-text"
                          onClick={() => {
                            changed();
                            setArt(null);
                            setSavedUri('');
                          }}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                  <input
                    ref={upload}
                    type="file"
                    aria-label="Token artwork file"
                    accept="image/png,image/jpeg,image/webp"
                    hidden
                    onChange={(e) => selectArt(e.target.files[0])}
                  />
                </div>
                <div className="ls-name-row">
                  <label htmlFor="mn-name">
                    Token name
                    <input
                      id="mn-name"
                      name="name"
                      autoComplete="off"
                      placeholder="Token name"
                      autoCapitalize="words"
                      required
                      maxLength={32}
                      value={fields.name}
                      onChange={(e) => edit('name', e.target.value)}
                    />
                  </label>
                  <label htmlFor="mn-symbol">
                    Symbol
                    <input
                      id="mn-symbol"
                      name="symbol"
                      autoComplete="off"
                      placeholder="TICKER"
                      required
                      pattern="[A-Z0-9]{1,10}"
                      maxLength={10}
                      value={fields.symbol}
                      onChange={(e) => edit('symbol', e.target.value.toUpperCase())}
                    />
                  </label>
                </div>
                <label>
                  Description <small>Optional</small>
                  <textarea
                    placeholder="What should holders know about this token?"
                    rows="2"
                    maxLength={280}
                    value={fields.description}
                    onChange={(e) => edit('description', e.target.value)}
                  />
                </label>
                <label htmlFor="mn-url">
                  Website or X profile <small>Optional</small>
                  <input
                    id="mn-url"
                    type="url"
                    placeholder="https://"
                    maxLength={500}
                    value={fields.website}
                    onChange={(e) => edit('website', e.target.value)}
                  />
                </label>
                <div className="ls-section-head ls-market-head">
                  <h2>Market terms</h2>
                  <span>Meteora · WBTC</span>
                </div>
                <FeeControl selected={fields.feeBps} pins={pins} update={(v) => edit('feeBps', v)} />
                <label htmlFor="mn-buy">
                  Creator first buy{' '}
                  <small>Optional · {Number(fields.firstBuyWbtc) > 0 ? 'WBTC' : 'SOL'}</small>
                  <input
                    id="mn-buy"
                    inputMode="decimal"
                    maxLength="24"
                    autoComplete="off"
                    placeholder="0.00"
                    value={Number(fields.firstBuyWbtc) > 0 ? fields.firstBuyWbtc : fields.firstBuySol}
                    onChange={(e) =>
                      edit(Number(fields.firstBuyWbtc) > 0 ? 'firstBuyWbtc' : 'firstBuySol', e.target.value)
                    }
                  />
                </label>
                {Number(fields.firstBuyWbtc) > 0 ? (
                  <p className="ls-status">
                    This saved draft uses WBTC.{' '}
                    <button type="button" className="ls-text" onClick={() => edit('firstBuyWbtc', '')}>
                      Use SOL instead
                    </button>
                  </p>
                ) : (
                  <p className="ls-status">
                    Your wallet converts the entered SOL to WBTC first. A second approval launches the token
                    and buys it on Meteora.
                  </p>
                )}
                <fieldset className="ls-inventory-mode">
                  <legend>Bitcoin launch mode</legend>
                  <label className="ls-inventory-choice">
                    <input
                      type="radio"
                      name="inventory-mode"
                      checked={fields.inventoryEnabled}
                      onChange={() => edit('inventoryEnabled', true)}
                    />
                    <span>
                      Native Bitcoin trading{' '}
                      <small>
                        Bind 500M units to a Bitcoin inventory output. Requires 1,000 sats of postage, mining
                        fees and six confirmations.
                      </small>
                    </span>
                  </label>
                  <label className="ls-inventory-choice">
                    <input
                      type="radio"
                      name="inventory-mode"
                      checked={!fields.inventoryEnabled}
                      onChange={() => edit('inventoryEnabled', false)}
                    />
                    <span>
                      Bitcoin registration only{' '}
                      <small>Inscribe the allocation. Token trading takes place on Solana.</small>
                    </span>
                  </label>
                </fieldset>
              </fieldset>
              <div className="ls-form-actions">
                <button type="submit" className="ls-primary" disabled={!!busy}>
                  {busy === 'review' ? 'Checking files…' : 'Review launch'} <span>→</span>
                </button>
                <small>{saveStatus}</small>
              </div>
            </form>
          ) : (
            <section ref={reviewBox} tabIndex="-1" className="ls-form ls-review">
              <div className="ls-section-head">
                <h2>Review launch</h2>
                <button
                  type="button"
                  className="ls-text"
                  onClick={() => {
                    rev.current++;
                    setReview(null);
                    setError('');
                  }}
                >
                  ← Edit details
                </button>
              </div>
              <h3>
                {review.name} <small>${review.symbol}</small>
              </h3>
              <dl className="ls-review-lines">
                <div>
                  <dt>Trading pair</dt>
                  <dd>{review.symbol} / WBTC</dd>
                </div>
                <div>
                  <dt>Chosen trading fee</dt>
                  <dd>{pct(review.feeBps)}</dd>
                </div>
                <div>
                  <dt>First buy</dt>
                  <dd>
                    {Number(review.firstBuyWbtc) > 0
                      ? review.firstBuyWbtc + ' WBTC'
                      : Number(review.firstBuySol) > 0
                        ? review.firstBuySol + ' SOL'
                        : 'None'}
                  </dd>
                </div>
                <div>
                  <dt>Artwork</dt>
                  <dd>{art?.name || 'Monogram'}</dd>
                </div>
              </dl>
              {review.inventoryEnabled && (
                <React.Suspense fallback={<p role="status">Opening Bitcoin inventory…</p>}>
                  <LaunchInventory draft={review} presetActive={!!pin} onVerified={setInventory} />
                </React.Suspense>
              )}
              {pin && <CreatorFeeTerms key={pin.config + pin.configHash + pin.feeBps} pin={pin} />}
              {needsHosting && !published && (
                <PublishArtwork
                  draft={review}
                  art={art}
                  savedUri={savedUri}
                  service={service}
                  onPublished={keepPublished}
                />
              )}
              {published && (
                <p className="ls-success">
                  Public metadata checked ·{' '}
                  <a href={published.uri} target="_blank" rel="noreferrer">
                    Inspect JSON ↗
                  </a>
                </p>
              )}
              {!pin && (
                <div className="ls-pending">
                  <b>{pct(review.feeBps)} preset awaits activation</b>
                  <p>
                    This draft is ready to save. An operator must activate the matching Meteora fee
                    configuration before a wallet can sign.
                  </p>
                  {isLoopback() && (
                    <a className="ls-text" href="#/operator">
                      Open operator setup →
                    </a>
                  )}
                </div>
              )}
              {pin && ready && <WalletFlow draft={draft} pin={pin} />}
              <div className="ls-form-actions">
                <button type="button" className="btn secondary" onClick={downloadDraft}>
                  Download launch draft
                </button>
              </div>
            </section>
          )}
          {error && (
            <p className="ls-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div>
          <LaunchPreview fields={fields} src={src} />
          <details className="ls-network-details">
            <summary>Mainnet readiness</summary>
            <p>
              {pin
                ? 'The selected fee has an active configuration. Wallet review simulates your exact transaction.'
                : 'You can design and review your draft now. Signing opens for each fee when its mainnet configuration is active.'}
            </p>
            {isLoopback() && <a href="#/operator">Operator setup ↗</a>}{' '}
            <a
              href={new URL('evidence/launch-mainnet-simulation.json', document.baseURI).href}
              target="_blank"
              rel="noreferrer"
            >
              Issuance simulation ↗
            </a>{' '}
            <a
              href={new URL('evidence/creator-sol-first-buy-simulation.json', document.baseURI).href}
              target="_blank"
              rel="noreferrer"
            >
              Creator SOL purchase simulation ↗
            </a>
          </details>
        </div>
      </div>
    </div>
  );
}
