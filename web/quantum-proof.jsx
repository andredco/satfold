import React, { useEffect, useState } from 'react';
import { useLookup, RecordView } from './proof-controls.jsx';
import './quantum.css';

const asset = (name) => new URL('evidence/' + name, document.baseURI).href;
const modes = ['Launch example', 'My proof', 'Sign a challenge'];

function Digests({ value }) {
  const rows = [
    ['Owner key', value.fingerprint],
    ['Signed message', value.messageDigest],
    ['Manifest', value.manifestDigest],
    ['Signed Solana transaction', value.solanaWireDigest],
  ].filter(([, digest]) => digest);
  return (
    <details className="qp-details">
      <summary>Inspect SHA-256 fingerprints</summary>
      <dl>
        {rows.map(([label, digest]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              <code>{digest}</code>
            </dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
async function checkExample(signal) {
  const response = await fetch(asset('satfold-genesis-vector.json'), { signal });
  if (!response.ok) throw Error('The launch example could not be loaded.');
  const vector = await response.json();
  const [{ verifyGenesisVector }, { checkSignature }] = await Promise.all([
    import('../mainnet/launch-vector.mjs'),
    import('./quantum-evidence.mjs'),
  ]);
  signal.throwIfAborted();
  const auth = verifyGenesisVector(vector);
  return {
    ...checkSignature(auth.proof),
    ...auth,
    example: vector.bitcoin,
    bitcoinReceipt: vector.bitcoinOwnerReceipt,
  };
}
function Bench({ mode }) {
  const [text, setText] = useState(''),
    [file, setFile] = useState(null);
  const [examined, setExamined] = useState(null);
  const job = useLookup(),
    isExample = mode === modes[0],
    isProof = mode === modes[1];
  const current = isExample ? mode : isProof ? file || text : text;
  function run() {
    setExamined(current);
    job.run(async (signal) => {
      if (isExample) return checkExample(signal);
      const api = await import('./quantum-evidence.mjs');
      if (isProof && (file?.size ?? new Blob([text]).size) > 250000) throw Error('Use a proof record under 250 kB.');
      let proof;
      if (isProof) {
        const input = JSON.parse(file ? await file.text() : text);
        if (input.scope && input.inscription) {
          const { verifyGenesisVector } = await import('../mainnet/launch-vector.mjs');
          const auth = verifyGenesisVector(input);
          return {
            ...api.checkSignature(auth.proof),
            ...auth,
            example: input.bitcoin,
            bitcoinReceipt: input.bitcoinOwnerReceipt,
          };
        }
        proof = input.proof || input.attestation?.proof || input;
      } else proof = api.signChallenge(text);
      signal.throwIfAborted();
      return { ...api.checkSignature(proof), proof };
    });
  }
  useEffect(() => {
    if (isExample) run();
  }, [isExample]);
  const value = examined === current && job.value;
  return (
    <div className="qp-columns">
      <section className="ws-card qp-work">
        <h2>
          {isExample
            ? 'Verify the launch example'
            : isProof
              ? 'Verify a saved proof'
              : 'Sign a message on this device'}
        </h2>
        <p>
          {isExample
            ? 'Check a Bitcoin regtest reveal with six confirmations and an offline Solana issuance signed by two test keys. The verifier reads the actual witness, memo and signature bytes.'
            : isProof
              ? 'Paste the proof from a coin page or open its JSON record. A signature-only file checks the signed bytes locally. Use the chain verifier to establish the public launch and its inclusion.'
              : 'The browser generates a disposable ML-DSA-44 key for your message and checks the signature against the original and an altered message.'}
        </p>
        {isProof && (
          <label className="qp-label">
            Proof JSON
            <textarea rows="3" spellCheck={false} maxLength={250000} value={text} disabled={!!file} placeholder="Paste a public proof" onChange={e => setText(e.target.value)} />
            <input
              type="file"
              accept=".json,application/json"
              onChange={(e) => {
                setFile(e.target.files?.[0] || null);
              }}
            />
          </label>
        )}
        {!isExample && !isProof && (
          <label className="qp-label">
            Your message
            <textarea
              maxLength={512}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Write a message to sign"
              rows="2"
            />
          </label>
        )}
        <button
          className="ws-cta"
          disabled={job.busy || (isProof && !file && !text.trim()) || (!isProof && !isExample && !text.trim())}
          onClick={run}
        >
          {job.busy
            ? 'Checking…'
            : isExample
              ? 'Recheck example'
              : isProof
                ? 'Verify this file'
                : 'Sign and verify'}
        </button>
        <div role="status" aria-live="polite">
          {examined === current && job.error && <p className="qp-error">{job.error}</p>}
          {value && (
            <>
              <dl className="qp-results">
                <div>
                  <dt>Original signed bytes</dt>
                  <dd>✓ Accepted</dd>
                </div>
                <div>
                  <dt>One signed bit changed</dt>
                  <dd>✓ Rejected</dd>
                </div>
                <div>
                  <dt>ML-DSA-44 signature</dt>
                  <dd>{value.signatureLength.toLocaleString('en-US')} bytes</dd>
                </div>
              </dl>
              {value.example && (
                <div className="qp-block">
                  <b>Bitcoin witness verified</b>
                  <span>
                    Regtest block {value.example.blockHeight} · <code>{value.example.inscriptionId}</code>
                  </span>
                </div>
              )}
              {value.bitcoinReceipt && (
                <div className="qp-block">
                  <b>Bitcoin owner signatures verified</b>
                  <span>Commit and reveal each carry a separate owner signature in the public receipt.</span>
                  <div className="qp-evidence-actions">
                    <RecordView data={value.bitcoinReceipt}>
                      View Bitcoin receipt
                    </RecordView>
                    <a className="mn-link" href="#/bitcoin-receipt">
                      Inspect both transactions
                    </a>
                  </div>
                </div>
              )}
              <Digests value={value} />
            </>
          )}
        </div>
      </section>
      <section className="ws-card qp-evidence">
        <h2>Check it independently</h2>
        <p>
          Verify the public evidence with Node.js 26 or later. The command uses
          Node’s built-in cryptography.
        </p>
        <div className="qp-evidence-actions">
          {value && (
            <RecordView data={value.proof}>
              View signature
            </RecordView>
          )}
          {isExample && (
            <a className="mn-link" href={asset('satfold-genesis-vector.json')} target="_blank" rel="noreferrer">
              View full launch example
            </a>
          )}
          <a className="mn-link" href="https://github.com/andredco/satfold/blob/main/public/evidence/verify-ml-dsa.mjs" target="_blank" rel="noreferrer">
            Read verifier source
          </a>
        </div>
        <pre>
          <code>node verify-ml-dsa.mjs satfold-signature.json</code>
        </pre>
        <a className="ws-textlink" href="#/mainnet-proof">
          Check a mainnet inscription
        </a>
      </section>
    </div>
  );
}
export default function QuantumPage() {
  const [mode, setMode] = useState(modes[0]);
  return (
    <div className="qp-page">
      <header className="mn-header">
        <h1>Signature lab</h1>
        <p className="subtitle">
          Verify the launch owner’s signature over the Bitcoin registration and signed Solana issuance. Run
          the same test with one changed bit. <a href="#/docs/proofs">Read the proof model</a>
        </p>
      </header>
      <div className="qp-switch" role="group" aria-label="Proof source">
        {modes.map((name) => (
          <button type="button" key={name} aria-pressed={name === mode} onClick={() => setMode(name)}>
            {name}
          </button>
        ))}
      </div>
      <Bench key={mode} mode={mode} />
    </div>
  );
}
