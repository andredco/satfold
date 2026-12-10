import React, { useEffect, useState } from 'react';
import {
  isLoopback,
  getMainnetTemplates,
  getMainnetTemplateByConfig,
  getMainnetTemplateScope,
} from './template.mjs';
import { policyFromFields } from './operator-policy.mjs';
import {
  reviewConfiguration,
  signConfiguration,
  submitConfiguration,
  checkConfiguration,
  activateConfiguration,
  savedConfigurationReceipt,
  checkImportedConfiguration,
  activateImportedConfiguration,
} from './activation.mjs';
import { connectSolana, getWalletSnapshot, subscribeWallet } from '../web/wallet-session.mjs';
import './operator.css';

const initial = {
  feeClaimer: '',
  leftoverReceiver: '',
  fee: '',
  creation: '',
  share: '',
  threshold: '',
  migration: '',
};
function Export({ label, filename, value }) {
  function download() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <button type="button" className="op-secondary" onClick={download}>
      {label}
    </button>
  );
}
function sol(lamports) {
  return (lamports / 1e9).toLocaleString('en-US', { maximumFractionDigits: 9 });
}
export default function OperatorPanel() {
  const [policy, setPolicy] = useState(initial);
  const [wallet, setWallet] = useState(null);
  const [address, setAddress] = useState('');
  const [review, setReview] = useState(null);
  const [initialReceipt] = useState(() => {
    try {
      return { receipt: isLoopback() ? savedConfigurationReceipt() : null };
    } catch (e) {
      return { error: e.message || 'This browser could not read its stored configuration receipt.' };
    }
  });
  const [receipt, setReceipt] = useState(initialReceipt.receipt);
  const [imported, setImported] = useState(null);
  const [importedText, setImportedText] = useState('');
  const [result, setResult] = useState(null);
  const [catalog, setCatalog] = useState(getMainnetTemplates);
  const active = catalog.length > 0;
  const receiptActive = !!(receipt && getMainnetTemplateByConfig(receipt.input.config, receipt.configHash));
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [approved, setApproved] = useState(false);
  useEffect(() => {
    if (!wallet) return;
    return subscribeWallet(() => {
      if (getWalletSnapshot().solana?.address === wallet.address && wallet.publicKey) return;
      setWallet(null);
      setAddress('');
      setReview(null);
    });
  }, [wallet]);
  async function run(label, task) {
    setBusy(label);
    setError('');
    try {
      await task();
    } catch (e) {
      setError(e.message || 'The request failed.');
    } finally {
      setBusy('');
    }
  }
  async function connect() {
    const provider = await connectSolana();
    setWallet(provider);
    setAddress(provider.publicKey.toBase58());
    setReview(null);
  }
  function edit(key, value) {
    setPolicy((old) => ({ ...old, [key]: value }));
    setReview(null);
    setApproved(false);
  }
  function field(key, label, hint, numeric = true) {
    return (
      <label className={'op-field' + (numeric ? '' : ' op-wide')} key={key}>
        <span>{label}</span>
        <input
          required
          inputMode={numeric ? 'decimal' : 'text'}
          autoComplete="off"
          spellCheck="false"
          value={policy[key]}
          onChange={(e) => edit(key, e.target.value)}
        />
        <small>{hint}</small>
      </label>
    );
  }
  if (!isLoopback()) return <p>The operator workspace runs on localhost.</p>;
  const newConfig =
    getMainnetTemplateScope() !== 'release' &&
    !initialReceipt.error &&
    (!receipt || receiptActive || result?.state === 'expired' || result?.state === 'failed');
  return (
    <section className="op-page" aria-labelledby="op-title">
      <header className="op-head">
        <div className="op-kicker">Operator workspace</div>
        <h1 id="op-title">Mainnet configuration</h1>
        <p>
          Activate reusable fee tiers for Satfold launches. Each tier sets a fixed swap fee on the bonding
          curve and at graduation.
        </p>
      </header>
      <div className="op-content">
        <aside className="op-overview">
          <h2>Issuance policy</h2>
          <dl>
            <dt>Solana supply</dt>
            <dd>500,000,000</dd>
            <dt>Bitcoin allocation</dt>
            <dd>500,000,000</dd>
            <dt>Decimals</dt>
            <dd>6</dd>
            <dt>Graduation</dt>
            <dd>DAMM v2</dd>
          </dl>
          <p>After finality, activate this configuration for launches in this localhost browser.</p>
          <a
            href="https://docs.meteora.ag/core-products/dbc/launch-configurations"
            target="_blank"
            rel="noreferrer"
          >
            Meteora configuration guide ↗
          </a>
        </aside>
        <div className="op-main">
          {active && (
            <article className="op-card">
              <div className="op-kicker">Active · {getMainnetTemplateScope()}</div>
              <h2>Available fee tiers</h2>
              {catalog.map((pin) => (
                <p key={pin.config}>
                  <strong>
                    {pin.feeBps == null
                      ? 'Historical configuration · verification only'
                      : pin.feeBps / 100 + '% trading fee'}
                  </strong>
                  <br />
                  <a
                    href={'https://explorer.solana.com/address/' + pin.config}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {pin.config} ↗
                  </a>
                </p>
              ))}
              <div className="op-actions">
                <a href="#/mainnet" className="op-primary">
                  Open launchpad →
                </a>
                <Export
                  label="Download release catalog"
                  filename="satfold-mainnet-templates.json"
                  value={catalog}
                />
              </div>
            </article>
          )}
          {newConfig && (
            <form
              className="op-card"
              onSubmit={(e) => {
                e.preventDefault();
                run('Simulating on mainnet…', async () => {
                  setApproved(false);
                  setReview(await reviewConfiguration(policyFromFields(policy), address));
                });
              }}
            >
              <h2>Economics & recipients</h2>
              <p>Connect the wallet that will pay the one-time configuration rent.</p>
              <button
                type="button"
                className="op-secondary"
                disabled={!!busy}
                onClick={() => run('Connecting…', connect)}
              >
                {address
                  ? 'Wallet · ' + address.slice(0, 6) + '…' + address.slice(-5)
                  : 'Connect operator wallet'}
              </button>
              <div className="op-actions">
                <button
                  type="button"
                  className="op-secondary"
                  disabled={!!busy}
                  onClick={() => {
                    setPolicy((old) => ({
                      ...old,
                      fee: '25',
                      share: '0',
                      creation: '0',
                      threshold: '0.1',
                      migration: '20',
                    }));
                    setReview(null);
                    setApproved(false);
                  }}
                >
                  Fill example economics
                </button>
              </div>
              <fieldset disabled={!!busy}>
                <div className="op-fields">
                  {field(
                    'feeClaimer',
                    'Partner fee recipient',
                    'Can claim partner trading fees, creation fees and surplus.',
                    false,
                  )}
                  {field(
                    'leftoverReceiver',
                    'Leftover token recipient',
                    'Receives any remaining Solana tokens after graduation.',
                    false,
                  )}
                  {field(
                    'fee',
                    'Trading fee · bps',
                    '25–300 bps (0.25%–3%). This sets the curve fee and the initial graduated-pool fee.',
                  )}
                  {field(
                    'creation',
                    'Pool creation fee · SOL',
                    'Enter 0 or 0.001–100. Meteora takes 10% of a nonzero fee.',
                  )}
                  {field(
                    'share',
                    'Creator fee share · %',
                    'Share of non-protocol curve trading fees. The partner takes the rest.',
                  )}
                  {field(
                    'threshold',
                    'Graduation threshold · WBTC',
                    'Amount of WBTC the curve must collect to graduate.',
                  )}
                  {field(
                    'migration',
                    'Supply at graduation · %',
                    'Share of the 500M Solana tokens used for migrated liquidity.',
                  )}
                </div>
              </fieldset>
              <p className="op-terms">
                Curve fees accrue in WBTC. The creator permanently locks 100% of migrated liquidity. Migration
                and base transfer fees are zero. The curve uses slot activation with no vesting, dynamic fees
                or reserved leftover inventory.
              </p>
              <button className="op-primary" disabled={!address || !!busy}>
                Simulate configuration
              </button>
            </form>
          )}
          {newConfig && review && (
            <article className="op-card">
              <div className="op-kicker">Simulation · slot {review.simulationSlot}</div>
              <h2>Review & sign</h2>
              <dl>
                <dt>Wallet debit including rent</dt>
                <dd>{sol(review.simulatedDebitLamports)} SOL</dd>
                <dt>Network fee included</dt>
                <dd>{sol(review.networkFeeLamports)} SOL</dd>
                <dt>Genesis allocations</dt>
                <dd>500M Solana / 500M Bitcoin</dd>
                <dt>Trading fees</dt>
                <dd>
                  {review.input.curve.fee.baseFeeParams.feeSchedulerParam.startingFeeBps} bps on the curve ·{' '}
                  {review.simulatedConfiguration.feeBps} bps at graduation
                </dd>
                <dt>Creator share of non-protocol trading fees</dt>
                <dd>{review.input.curve.fee.creatorTradingFeePercentage}%</dd>
                <dt>Fee per launch</dt>
                <dd>{review.input.curve.fee.poolCreationFee} SOL</dd>
                <dt>Migration</dt>
                <dd>
                  {review.input.curve.migrationQuoteThreshold} WBTC threshold ·{' '}
                  {review.input.curve.percentageSupplyOnMigration}% of Solana supply
                </dd>
                <dt>Partner fee recipient</dt>
                <dd>
                  <code>{review.input.feeClaimer}</code>
                </dd>
                <dt>Leftover recipient</dt>
                <dd>
                  <code>{review.input.leftoverReceiver}</code>
                </dd>
                <dt>New configuration</dt>
                <dd>
                  <code>{review.input.config}</code>
                </dd>
              </dl>
              <details>
                <summary>Inspect reviewed policy and unsigned transaction</summary>
                <pre>{JSON.stringify(review, null, 2)}</pre>
              </details>
              <label className="op-approval">
                <input type="checkbox" checked={approved} onChange={(e) => setApproved(e.target.checked)} /> I
                approve these recipients, fees and migration terms for the platform.
              </label>
              <div className="op-actions">
                <button
                  type="button"
                  className="op-primary"
                  disabled={!!busy || !approved}
                  onClick={() =>
                    run('Waiting for wallet…', async () => {
                      setReceipt(await signConfiguration(review, wallet));
                      setReview(null);
                      setResult(null);
                    })
                  }
                >
                  Sign in wallet
                </button>
                <Export label="Download review" filename="satfold-configuration-review.json" value={review} />
              </div>
            </article>
          )}
          {receipt && (
            <article className="op-card">
              <div className="op-kicker">Configuration receipt</div>
              <h2>{result?.state === 'finalized' ? 'Finalized on Solana' : 'Signed transaction'}</h2>
              <p>
                <a
                  href={'https://explorer.solana.com/tx/' + receipt.signature}
                  target="_blank"
                  rel="noreferrer"
                >
                  {receipt.signature} ↗
                </a>
              </p>
              <p>
                {result?.detail ||
                  'The signed bytes are saved in this browser. Submission pays the reviewed mainnet cost.'}
              </p>
              <div className="op-actions">
                {!receiptActive && (!result || result.state === 'signed') && (
                  <button
                    type="button"
                    className="op-primary"
                    disabled={!!busy}
                    onClick={() =>
                      run('Submitting…', async () => setResult(await submitConfiguration(receipt)))
                    }
                  >
                    Submit to mainnet
                  </button>
                )}
                {!receiptActive && result?.state === 'finalized' && (
                  <button
                    type="button"
                    className="op-primary"
                    disabled={!!busy}
                    onClick={() =>
                      run('Checking activation…', async () => {
                        const r = await activateConfiguration(receipt);
                        setResult(r);
                        setCatalog(getMainnetTemplates());
                      })
                    }
                  >
                    Activate on localhost
                  </button>
                )}
                <button
                  type="button"
                  disabled={!!busy}
                  className="op-secondary"
                  onClick={() =>
                    run('Checking finality…', async () => setResult(await checkConfiguration(receipt)))
                  }
                >
                  Check finality
                </button>
                <Export
                  label="Download receipt"
                  filename="satfold-configuration-receipt.json"
                  value={receipt}
                />
              </div>
            </article>
          )}
          {initialReceipt.error && (
            <p role="alert" className="op-message op-error">
              {initialReceipt.error} New configuration creation is disabled until the existing receipt is
              resolved.
            </p>
          )}
          {getMainnetTemplateScope() !== 'release' && (
            <article className="op-card">
              <details>
                <summary>Recover a finalized configuration</summary>
                <p>
                  Open a downloaded signed receipt. The checker looks up the creation on Solana and compares
                  the signed terms and finalized account.
                </p>
                <label className="op-field">
                  <span>Signed receipt · JSON</span>
                  <input
                    type="file"
                    accept=".json,application/json"
                    disabled={!!busy}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      setImported(null);
                      setImportedText('');
                      if (!file) return;
                      run('Checking the signed receipt…', async () => {
                        if (file.size > 32768) throw Error('Choose a configuration receipt under 32 KiB.');
                        const text = await file.text();
                        const r = await checkImportedConfiguration(text);
                        setImported(r);
                        setImportedText(text);
                      });
                    }}
                  />
                </label>
                {imported && (
                  <div>
                    <h2>Recovered mainnet configuration</h2>
                    <dl>
                      <dt>Creation · finalized slot {imported.slot}</dt>
                      <dd>
                        <a
                          href={'https://explorer.solana.com/tx/' + imported.receipt.signature}
                          target="_blank"
                          rel="noreferrer"
                        >
                          View signed transaction ↗
                        </a>
                      </dd>
                      <dt>Configuration</dt>
                      <dd>
                        <code>{imported.proof.config}</code>
                      </dd>
                      <dt>Fee recipient</dt>
                      <dd>
                        <code>{imported.proof.feeClaimer}</code>
                      </dd>
                      <dt>Leftover receiver</dt>
                      <dd>
                        <code>{imported.proof.leftoverReceiver}</code>
                      </dd>
                      <dt>Pool creation fee</dt>
                      <dd>{imported.proof.poolCreationFeeLamports} lamports</dd>
                      <dt>Initial curve fee</dt>
                      <dd>
                        {(100 * Number(imported.proof.initialFeeNumerator)) /
                          Number(imported.proof.feeDenominator)}
                        %
                      </dd>
                      <dt>Creator choice for new launches</dt>
                      <dd>
                        {imported.proof.feeBps == null
                          ? 'Historical registration verification only'
                          : imported.proof.feeBps / 100 + '% fixed trading fee'}
                      </dd>
                      <dt>Supply</dt>
                      <dd>500M Solana / 500M Bitcoin</dd>
                    </dl>
                    <details>
                      <summary>Inspect signed economic policy</summary>
                      <pre>{JSON.stringify(imported.receipt.input.curve, null, 2)}</pre>
                    </details>
                    <button
                      type="button"
                      className="op-primary"
                      disabled={!!busy}
                      onClick={() =>
                        run('Verifying finalized configuration…', async () => {
                          await activateImportedConfiguration(importedText);
                          setCatalog(getMainnetTemplates());
                        })
                      }
                    >
                      Activate recovered terms on localhost
                    </button>
                  </div>
                )}
              </details>
            </article>
          )}
          {busy && (
            <p role="status" className="op-message">
              {busy}
            </p>
          )}
          {error && (
            <p role="alert" className="op-message op-error">
              {error}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
