import React, { useRef, useState } from 'react';
import { RecordView, useLookup } from './proof-controls.jsx';
import './bitcoin-owner-receipt.css';

const format = 'satfold/bitcoin-owner-receipt/1';
const fields = ['format', 'inscriptionId', 'commitHex', 'revealHex', 'commitSignature', 'revealSignature'];
const receiptApi = () => import('../mainnet/bitcoin-owner-receipt.mjs');
const regtestVector = () => new URL('evidence/satfold-genesis-vector.json', document.baseURI);
const short = value => value.slice(0, 9) + '…' + value.slice(-9);
const number = n => n.toLocaleString('en-US');

function publicReceipt(value) {
  if (!value || value.format !== format || Object.keys(value).length !== fields.length ||
      fields.some(field => typeof value[field] !== 'string'))
    throw Error('Choose a public Satfold Bitcoin owner receipt JSON.');
  return Object.fromEntries(fields.map(field => [field, value[field]]));
}

async function getLiveLaunch(inscriptionId, signal) {
  if (!/^[0-9a-f]{64}i0$/.test(inscriptionId))
    throw Error('Enter the 64-character reveal transaction ID followed by i0.');
  const [{ inspectMainnetLaunch }, api] = await Promise.all([
    import('./profile-mainnet.mjs'), receiptApi(),
  ]);
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(75_000)]);
  const [launch, inputs] = await Promise.all([
    inspectMainnetLaunch({ inscriptionId, signal: bounded }),
    api.readBitcoinReceiptInputs(inscriptionId, { signal: bounded }),
  ]);
  const attestation = launch.attestation;
  if (!launch.ok || launch.status !== 'verified-genesis' || !launch.directoryEligible || !attestation)
    throw Error(launch.checks.find(check => check.status !== 'passed' && check.detail)?.detail ||
      'A verified Satfold v2 launch and its activated Meteora configuration are required.');
  const evidence = api.inspectBitcoinReceiptInputs(inputs);
  if (evidence.inscriptionId !== inscriptionId || evidence.manifestDigest !== attestation.manifestDigest ||
      evidence.solanaWireDigest !== attestation.solanaWireDigest || evidence.launchTx !== launch.signature ||
      evidence.ownerFingerprint !== attestation.ownerFingerprint)
    throw Error('The Bitcoin transaction pair differs from the verified launch authorization.');
  return {
    id: inscriptionId, inputs, evidence, name: launch.manifest.name, symbol: launch.manifest.symbol,
    bitcoinHeight: launch.bitcoinHeight, slot: launch.solanaSlot, checked: new Date().toISOString(),
  };
}

function TxCards({ evidence, signed }) {
  return <div className="br-transactions">{['commit', 'reveal'].map((role, index) => {
    const tx = evidence[role];
    return <section key={role}><div className="br-tx-head"><h3>{index === 0 ? 'Commit transaction' : 'Reveal transaction'}</h3>
      <small>{number(tx.wireBytes)} bytes</small></div>
      <p>{signed ? 'ML-DSA-44 signature verified' : 'Exact transaction ready for signing'}</p>
      <dl><div><dt>Transaction ID</dt><dd>{tx.txid}</dd></div>
        <div><dt>Witness transaction ID</dt><dd>{tx.wtxid}</dd></div>
        <div><dt>Full transaction SHA-256</dt><dd>{tx.wireDigest}</dd></div></dl>
    </section>;
  })}</div>;
}

function PublicActions({ receipt }) {
  const [message, setMessage] = useState('');
  async function copy() {
    try { await navigator.clipboard.writeText(JSON.stringify(receipt, null, 2)); setMessage('Public receipt copied.'); }
    catch { setMessage('Clipboard unavailable. Open the public receipt to select its text.'); }
  }
  return <div className="br-actions"><RecordView data={receipt}>View public receipt</RecordView>
    <button type="button" className="br-secondary" onClick={copy}>Copy JSON</button><span role="status">{message}</span></div>;
}

function ChainStatus({ live }) {
  return <div className="br-chain-success" role="status"><strong>Matched to Bitcoin and Solana mainnet</strong>
    <p>{live.name} · {live.symbol}. Bitcoin reveal at block {number(live.bitcoinHeight)}. Solana issuance finalized at slot {number(live.slot)}.</p>
    <span>Checked {new Date(live.checked).toLocaleString()} · </span><a href={'#/mainnet-proof/'+live.id}>Launch report →</a>
  </div>;
}
function LiveComparison({ receipt }) {
  const job = useLookup();
  function check() {
    job.run(async signal => {
      const live = await getLiveLaunch(receipt.inscriptionId, signal);
      if (receipt.commitHex !== live.inputs.commitHex || receipt.revealHex !== live.inputs.revealHex)
        throw Error('The receipt bytes differ from the Bitcoin mainnet transactions.');
      return live;
    });
  }
  return <section className="br-live"><h3>Chain acceptance</h3>
    {job.value ? <ChainStatus live={job.value}/> : <>
      <p>The signatures passed locally. Compare the exact bytes with confirmed Bitcoin transactions and the linked finalized Solana launch.</p>
      <button type="button" className="br-secondary" onClick={check} disabled={job.busy}>{job.busy ? 'Checking both chains…' : 'Compare with mainnet'}</button>
      {job.error && <p role="status" className="br-error">{job.error}</p>}
    </>}
  </section>;
}

function CheckReceipt({ initial }) {
  const job = useLookup();
  function inspect(file, sample) {
    job.run(async signal => {
      const api = await receiptApi();
      let data;
      if (sample) {
        const res = await fetch(regtestVector(), { signal });
        if (!res.ok) throw Error('The packaged Bitcoin example is unavailable.');
        const vector = await res.json(); data = vector.bitcoinOwnerReceipt;
      } else {
        if (!file || file.size > 17 * 1024 * 1024 || !file.size) throw Error('Choose a public receipt JSON up to 17 MiB.');
        try { data = JSON.parse(await file.text()); } catch { throw Error('The selected file is not valid JSON.'); }
      }
      signal.throwIfAborted();
      const receipt = publicReceipt(data);
      const evidence = api.verifyBitcoinOwnerReceipt(receipt, sample ? undefined : initial || undefined);
      return { receipt, evidence, sample };
    });
  }
  const value = job.value;
  return <div className="br-work">
    <section className="br-panel"><h2>Check a receipt file</h2>
      <p>Open a public JSON receipt to verify each transaction’s ownership signature on this device.</p>
      {initial && <p className="br-binding">Expected inscription <b>{short(initial)}</b></p>}
      <div className="br-actions"><label className="br-file">Choose public receipt<input type="file" aria-label="Choose public receipt" accept=".json,application/json"
        onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f) inspect(f,false);}}/></label>
        <button type="button" className="br-secondary" onClick={()=>inspect(null,true)}>Try regtest example</button></div>
      {job.busy && <p role="status">Checking both transaction signatures…</p>}
      {job.error && <p role="status" className="br-error">{job.error}</p>}
    </section>
    {value && <section className="br-panel br-result"><div className="br-result-head"><div><p className="br-eyebrow">{value.sample ? 'Bitcoin regtest example' : 'Local signature check'}</p>
      <h2>Both transaction signatures verified</h2></div></div>
      <p>Each signature binds the launch to the full commit and reveal transaction digests, including witness data. One signature identifies the commit, the other the reveal.</p>
      <TxCards evidence={value.evidence} signed/>
      <details className="br-identifiers"><summary>View launch identifiers</summary><dl>
        <div><dt>Genesis inscription</dt><dd>{value.evidence.inscriptionId}</dd></div>
        <div><dt>Owner key SHA-256</dt><dd>{value.evidence.ownerFingerprint}</dd></div>
        <div><dt>Launch manifest SHA-256</dt><dd>{value.evidence.manifestDigest}</dd></div>
        <div><dt>Signed Solana transaction SHA-256</dt><dd>{value.evidence.solanaWireDigest}</dd></div>
      </dl></details>
      {value.sample ? <p className="br-binding">This example uses Bitcoin regtest transactions and a locally signed Solana launch. <a href="#/quantum">Inspect the launch signature →</a></p> :
        <LiveComparison receipt={value.receipt}/>}
      <PublicActions receipt={value.receipt}/>
    </section>}
  </div>;
}

function SignStep({ live }) {
  const keyInput = useRef(null);
  const pastedKey = useRef(null);
  const [selected,setSelected] = useState(false);
  const job = useLookup();
  function sign() {
    const keyFile = keyInput.current?.files?.[0] || new Blob([pastedKey.current?.value || '']);
    if (pastedKey.current) pastedKey.current.value='';
    if (keyInput.current) keyInput.current.value='';
    setSelected(false);
    job.run(async signal => {
      if (!keyFile || !keyFile.size || keyFile.size > 4096) throw Error('Select the mainnet owner PEM saved during this launch (up to 4 KiB).');
      const api = await receiptApi();
      const bytes = new Uint8Array(await keyFile.arrayBuffer());
      try {
        signal.throwIfAborted();
        const receipt = publicReceipt(api.signBitcoinOwnerReceipt(live.inputs, new TextDecoder().decode(bytes)));
        const evidence = api.verifyBitcoinOwnerReceipt(receipt,live.id);
        return { receipt,evidence };
      } catch { throw Error('The ownership key could not sign this launch. Select its original mainnet owner PEM.'); }
      finally { bytes.fill(0); }
    });
  }
  return <section className="br-panel br-sign"><h2>{job.value ? 'Public receipt created' : 'Sign both transactions locally'}</h2>
    <ChainStatus live={live}/>
    <TxCards evidence={job.value?.evidence || live.evidence} signed={Boolean(job.value)}/>
    {job.value ? <PublicActions receipt={job.value.receipt}/> : <>
      <p>Choose the owner PEM saved during launch. This local action attests the exact historical transactions and produces a shareable receipt. Your key stays on this device.</p>
      <label className="br-key">Launch ownership key <input ref={keyInput} type="file" accept=".pem,application/x-pem-file" onChange={e=>{pastedKey.current.value=''; setSelected(Boolean(e.target.files?.[0]));}}/></label>
      <details><summary>Paste the ownership key instead</summary><label className="br-key">Owner PEM<textarea ref={pastedKey} autoComplete="off" spellCheck={false} maxLength={4096} onChange={e=>{keyInput.current.value=''; setSelected(Boolean(e.target.value.trim()));}}/></label></details>
      <div className="br-actions"><button type="button" className="br-primary" disabled={!selected||job.busy} onClick={sign}>{job.busy?'Signing locally…':'Sign and create public receipt'}</button></div>
      {job.error && <p role="status" className="br-error">{job.error}</p>}
    </>}
  </section>;
}

function CreateReceipt({ initial }) {
  const [id,setId] = useState(initial || '');
  const job = useLookup();
  const normalized = id.trim().toLowerCase();
  const [lookedUp,setLookedUp] = useState('');
  function inspect(e) {
    e.preventDefault(); setLookedUp(normalized);
    job.run(signal=>getLiveLaunch(normalized,signal));
  }
  const live=job.value?.id===normalized?job.value:null;
  return <div className="br-work"><section className="br-panel"><h2>Find a confirmed launch</h2>
    <p>Start with its Bitcoin genesis inscription. Satfold verifies the commit and reveal, the linked Solana issuance and the activated Meteora configuration before opening the key step.</p>
    <form className="br-lookup" onSubmit={inspect}><label htmlFor="br-inscription">Bitcoin mainnet inscription ID</label>
      <div><input id="br-inscription" value={id} onChange={e=>setId(e.target.value)} autoComplete="off" autoCapitalize="off" spellCheck="false" required maxLength="80" placeholder="Reveal transaction ID followed by i0"/>
      <button type="submit" className="br-primary" disabled={job.busy}>{job.busy?'Verifying launch…':'Verify launch'}</button></div></form>
    {job.error && lookedUp===normalized && <p role="status" className="br-error">{job.error}</p>}</section>
    {live && <SignStep key={live.id} live={live}/>}
  </div>;
}

export default function BitcoinOwnerReceipt({ initial = '' }) {
  const [mode,setMode] = useState('check');
  return <article className="br-page"><header className="mn-header"><h1>Bitcoin owner receipts</h1>
    <p className="subtitle">Verify the launch owner’s post-quantum signatures over the exact Bitcoin commit and reveal transactions, or create a public receipt after confirmation.</p></header>
    <div className="br-modes" role="group" aria-label="Receipt action">
      <button type="button" aria-pressed={mode==='check'} onClick={()=>setMode('check')}>Check receipt</button>
      <button type="button" aria-pressed={mode==='create'} onClick={()=>setMode('create')}>Create receipt</button></div>
    {mode==='check' ? <CheckReceipt initial={initial}/> : <CreateReceipt initial={initial}/>}
    <footer className="br-footer"><a href="#/docs/proofs">How launch proofs work →</a><a href="#/quantum">Signature lab →</a></footer>
  </article>;
}
