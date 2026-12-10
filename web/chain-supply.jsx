import React from 'react';
import { MAINNET_SUPPLY } from '../mainnet/preset.mjs';
import './chain-supply.css';

const full = new Intl.NumberFormat('en-US');
const compact = new Intl.NumberFormat('en-US', { notation: 'compact' });

export function bitcoinLinks(id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{64}i0$/.test(id)) return null;
  return {
    inscription: 'https://ordinals.com/inscription/' + id,
    transaction: 'https://mempool.space/tx/' + id.slice(0, 64),
    terminal: '#/terminal/' + id,
  };
}

export function ChainSupply({ launch, title = 'One supply, two records' }) {
  const { cap, bitcoinAllocation, solanaAllocation, decimals } = launch ?? MAINNET_SUPPLY;
  const scale = 10n ** BigInt(decimals);
  const halves = [
    {
      key: 'btc',
      chain: 'Bitcoin',
      raw: BigInt(bitcoinAllocation),
      location: 'Assigned to the owner in a Bitcoin inscription',
    },
    {
      key: 'sol',
      chain: 'Solana',
      raw: BigInt(solanaAllocation),
      location: 'Issued into the Meteora pool at launch',
    },
  ];
  return (
    <section className="sf-chain-supply" aria-label={title}>
      <h2>{title}</h2>
      <p>Both chains point to the same launch. The original supply is counted once.</p>
      <figure>
        <figcaption>
          Combined supply at launch <strong>{full.format(BigInt(cap) / scale)}</strong>
        </figcaption>
        <div className="sf-chain-supply-bars" aria-hidden="true">
          {halves.map(({ key, raw }) => (
            <i key={key} data-chain={key} style={{ flexGrow: Number((raw * 10000n) / BigInt(cap)) }} />
          ))}
        </div>
        <div className="sf-chain-supply-legs">
          {halves.map(({ key, chain, raw, location }) => (
            <div key={key} data-chain={key}>
              <b>{chain}</b>
              <strong>
                {compact.format(raw / scale)} <small>· {full.format((raw * 100n) / BigInt(cap))}%</small>
              </strong>
              <span>{location}</span>
            </div>
          ))}
        </div>
      </figure>
      <h3>Where the price comes from</h3>
      <p>
        The chart follows one Meteora pool priced in wrapped bitcoin (WBTC). A native Bitcoin order uses that
        same pool’s quote for the amount paid. The network, fees and time of the quote affect the final cost.
      </p>
      <details>
        <summary>Can I trade the Bitcoin allocation?</summary>
        <p>
          {launch?.protocol === 'satfold/dbc-3'
            ? 'Yes. Choose Receive on Bitcoin to review an order against the anchored inventory. Once both parties sign, payment and token delivery share one Bitcoin transaction.'
            : 'Native delivery requires a launch that committed Bitcoin inventory before issuance. Historical registrations record the opening allocation. Open a verified coin page to see its supported delivery networks.'}
        </p>
      </details>
      <a className="sf-guide-link" href="#/docs/how-it-works">
        How the supply and trading work
      </a>
    </section>
  );
}
