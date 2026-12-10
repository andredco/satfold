import React, { useEffect } from 'react';
import { useLookup, Export } from './proof-controls.jsx';
import { summarizeEarnings } from '../mainnet/accounting.mjs';
import './protocol-revenue.css';

export function displayUnits(value, places) {
  const raw = BigInt(value), base = 10n ** BigInt(places);
  const fraction = (raw % base).toString().padStart(places, '0').replace(/0+$/, '');
  return (raw / base).toLocaleString('en-US') + (fraction ? '.' + fraction : '');
}
function bounds(min, max, decimals = 8) {
  return (BigInt(min) === BigInt(max) ? '' : '≥ ') + displayUnits(min, decimals);
}
async function report(signal) {
  const { listVerifiedLaunches } = await import('../mainnet/registry.mjs');
  const listings = new Map();
  let page = 0, incomplete = false, pending = 0, missing = false;
  const visited = new Set();
  while (page != null) {
    if (visited.has(page)) throw Error('The directory changed during this read. Refresh the report.');
    visited.add(page);
    const part = await listVerifiedLaunches({ signal, page, pageSize: 20 });
    signal.throwIfAborted();
    missing ||= part.templateMissing;
    incomplete ||= part.sourceUnavailable || (part.partial && part.nextPage == null);
    pending += part.pending;
    for (const launch of part.launches) {
      if (launch.accounting?.trading && launch.accounting?.tradingBase) listings.set(launch.mint, launch);
      else incomplete = true;
    }
    page = part.nextPage;
  }
  const launches = [...listings.values()];
  const totals = summarizeEarnings(launches);
  return { launches, totals, incomplete: incomplete || pending > 0, pending, missing };
}
function MainnetRun() {
  const proof = useLookup();
  const url = new URL('evidence/launch-mainnet-simulation.json', document.baseURI).href;
  useEffect(() => {
    proof.run(async signal => {
      const response = await fetch(url, { signal });
      if (!response.ok) throw Error('Simulation report unavailable.');
      const data = await response.json();
      if (data.status !== 'unsigned-simulation-only' || data.network !== 'solana-mainnet-beta' ||
          data.broadcast !== false || data.signature !== null) throw Error('Unrecognized simulation report.');
      return data;
    });
  }, []);
  const p = proof.value;
  return <section className="sf-mainnet-run"><div><p className="sf-label">Mainnet test</p><h2>Configuration and token issuance</h2>
    <p>{p ? <>At Solana slot {p.slot.toLocaleString('en-US')}, an unsigned simulation created the WBTC pool and placed {displayUnits(p.baseVaultAmount, p.supply.decimals)} tokens in its vault. It recorded a {p.dbcFeeBps / 100}% trading fee and revoked mint and freeze authority.</> : proof.error || 'Reading the unsigned simulation record…'}</p>
    {p && <small>Example Solana debit including rent and network fees · {displayUnits(p.simulatedDebitLamports,9)} SOL. Bitcoin inscription fees are separate.</small>}</div>
    <div className="sf-test-actions">
      <a href={url} download>Download 3% simulation ↓</a>
      <a href={new URL('evidence/launch-mainnet-minimum-fee.json', document.baseURI).href} download>Download 0.25% simulation ↓</a>
      <a href="#/operator">Set up a funded test →</a>
    </div></section>;
}
export function ProtocolRevenue() {
  const job = useLookup();
  const refresh = () => job.run(report);
  useEffect(() => {
    refresh();
    window.addEventListener('kilnmark:template', refresh);
    const sync = e => { if (!e.key || e.key.includes('operator:active')) refresh(); };
    window.addEventListener('storage', sync);
    return () => { window.removeEventListener('kilnmark:template', refresh); window.removeEventListener('storage', sync); };
  }, []);
  const r = job.value, t = r?.totals;
  const unknown = !r || (r.incomplete && !r.launches.length);
  const snapshot = r && { network:'solana-mainnet',scope:'verified-directory-dbc-partner-fees',partial:r.incomplete, launches:r.launches.map(l=>({name:l.name,symbol:l.symbol,inscription:l.id,mint:l.mint,pool:l.pool,config:l.config,accounting:l.accounting})) };
  return <article className="sf-report">
    <header className="sf-report-head"><div><p className="sf-label">Protocol</p><h1>Protocol earnings</h1>
      <p>Trading and launch fees earned by Satfold’s configured fee recipients across verified launches.</p></div>
      <button type="button" className="sf-quiet-button" disabled={job.busy} onClick={refresh}>↻ Refresh</button></header>
    <div className="sf-revenue-grid">
      <section className="sf-revenue-main"><h2>Trading fees earned</h2><strong>{unknown ? '—' : bounds(t.min,t.max)} <small>WBTC</small></strong>
        <span>{unknown ? (job.error || 'Reading verified pool accounts') : r.missing ? 'No active mainnet configuration in this workspace' : r.incomplete ? 'Verified subtotal · some records unavailable' : 'Partner share on verified bonding curves'}</span>
      </section>
      <section><h2>Available to claim</h2><strong>{unknown ? '—' : displayUnits(t.unclaimed,8)} <small>WBTC</small></strong><span>Unclaimed partner trading fees</span></section>
      <section><h2>Launch fees earned</h2><strong>{unknown ? '—' : displayUnits(t.creation,9)} <small>SOL</small></strong><span>Partner share of pool creation fees</span></section>
    </div>
    <section className="sf-report-ledger"><header><div><h2>Revenue by launch</h2><p>{r ? r.launches.length.toLocaleString('en-US')+' verified '+(r.launches.length === 1 ? 'market' : 'markets') : 'Checking the launch directory'}</p></div>
      {r && <Export file="satfold-protocol-fees.json" data={snapshot}>Download records ↓</Export>}</header>
      <div role="status">{job.error || (r?.incomplete ? 'Coverage is incomplete. Totals include only the verified accounts returned by this read.' : null)}</div>
      {r && r.launches.length===0 && <div className="sf-report-empty"><strong>{r.incomplete ? 'Awaiting complete pool records' : 'No verified mainnet earnings recorded'}</strong><p>The first verified launch will appear here with its pool, fee recipient and finalized slot.</p><a href="#/mainnet">Prepare a launch →</a></div>}
      {r?.launches.length>0 && <div className="sf-table-wrap"><table><thead><tr><th>Token</th><th>Earned · WBTC</th><th>Claimable · WBTC</th><th>Launch fee · SOL</th><th>Proof</th></tr></thead><tbody>{r.launches.map(l=><tr key={l.mint}><td><a href={'#/token/'+l.id}>{l.name} <small>{l.symbol}</small></a></td><td>{bounds(l.accounting.trading.min,l.accounting.trading.max)}</td><td>{displayUnits(l.accounting.trading.unclaimed,8)}</td><td>{displayUnits(l.accounting.creation,9)}</td><td><a href={'https://explorer.solana.com/address/'+l.pool} target="_blank" rel="noreferrer">Slot {l.accounting.slot.toLocaleString('en-US')} ↗</a></td></tr>)}</tbody></table></div>}
      {t?.baseFeesPresent && <details className="sf-report-notes">
        <summary>Trading fees earned in launched tokens</summary>
        <p>These fees were collected in each token’s own units.</p>
        <div className="sf-table-wrap"><table><thead><tr><th>Token</th><th>Earned</th><th>Claimable</th></tr></thead>
          <tbody>{r.launches.filter(l => BigInt(l.accounting.tradingBase.max) > 0n).map(l =>
            <tr key={l.mint}><td><a href={'#/token/' + l.id}>{l.name} <small>{l.symbol}</small></a></td>
              <td>{bounds(l.accounting.tradingBase.min, l.accounting.tradingBase.max, l.decimals)}</td>
              <td>{displayUnits(l.accounting.tradingBase.unclaimed, l.decimals)}</td></tr>)}</tbody></table></div>
      </details>}
    </section>
    <details className="sf-report-notes"><summary>How Satfold counts earnings</summary><p>Each row comes from a finalized Meteora bonding-curve pool linked to a verified Bitcoin registration. Trading revenue is the launchpad partner’s share after Meteora and creator fees. Launch revenue is the partner share of the configured SOL creation fee. The two assets are reported separately.</p>
      <p>Meteora rounds the creator’s share on every swap. When fees have already been claimed and the lifetime counters support a range, ≥ marks the proven lower bound. The downloadable records include both bounds, the exact unclaimed amount, recipient, and slot.</p><p>This report covers DBC trading and creation fees. Graduation surplus, migrated-pool LP income, and fees charged by swap providers are outside its scope.</p>
      <a href="https://docs.meteora.ag/core-products/dbc/formulas" target="_blank" rel="noreferrer">Meteora fee formulas ↗</a></details>
    <MainnetRun/>
    <footer><a href="#/docs">Read the technical guide →</a><a href="#/mainnet-proof">Verify a registration →</a><a href="#/operator">Operator setup →</a></footer>
  </article>;
}
