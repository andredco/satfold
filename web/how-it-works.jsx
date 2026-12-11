import React, { useState } from 'react';

const tracks = {
  'Buy with SOL': [
    [
      'Your Solana wallet',
      'Spend SOL',
      'Enter a SOL budget. The quote states the trade size and minimum token delivery. Leave SOL for network fees and account setup.',
    ],
    [
      'Conversion',
      'SOL → WBTC',
      'Satfold prepares the conversion into the wrapped bitcoin mint used by the launch pool. The wallet shows the transaction for approval.',
    ],
    [
      'Meteora pool',
      'WBTC → token',
      'The direct route buys from the registered pool. Your tokens arrive at the connected Solana address.',
    ],
  ],
  'Sell for SOL': [
    [
      'Your Solana wallet',
      'Sell tokens',
      'Choose how many tokens to sell. The mint address must match the Bitcoin registration.',
    ],
    [
      'Meteora pool',
      'Token → WBTC',
      'The launch pool quotes the sale in wrapped bitcoin using current liquidity and fees.',
    ],
    [
      'Your Solana wallet',
      'WBTC → SOL',
      'The conversion exchanges the WBTC proceeds for SOL. Review the minimum you receive before signing.',
    ],
  ],
  'Receive on Bitcoin': [
    [
      'Registered Bitcoin inventory',
      'Choose your BTC amount',
      'A native-enabled launch commits its first 500 million Bitcoin units to a specific Bitcoin output before Solana issuance. The app follows confirmed spends to find the current inventory.',
    ],
    [
      'Meteora reference',
      'Lock the token amount',
      'One BTC satoshi counts as one WBTC base unit for the reference quote. The site asks the verified Meteora pool how many token units that input would buy. The BTC amount, token quantity and Solana slot are committed to your order.',
    ],
    [
      'Bitcoin settlement',
      'Receive a token output',
      'Buyer and inventory owner sign the same Bitcoin transaction. It pays BTC to the seller, delivers a 1,000-sat token output to the buyer and returns the remaining inventory. Save the order receipt and reserve the token output in your wallet.',
    ],
  ],
  'BTC to Solana': [
    [
      'Bitcoin wallet',
      'Choose your refund address',
      'This optional funding route starts with native BTC. It names a receiving Solana address and a Bitcoin refund address.',
    ],
    [
      'Provider',
      'Fund SOL on Solana',
      'Availability depends on provider checks, fees and confirmation times. A verified payable quote must be available before a deposit address can be shown.',
    ],
    [
      'Solana wallet',
      'Approve the pool purchase',
      'Once funded, approve the SOL purchase on Meteora. The tokens arrive on Solana.',
    ],
  ],
};

function BitcoinSettlementProof() {
  const [proof, setProof] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const file = new URL('evidence/bitcoin-allocation-settlement.json', document.baseURI).href;
  async function verify() {
    setBusy(true);
    setError('');
    try {
      const [res, lib] = await Promise.all([fetch(file), import('../mainnet/bitcoin-allocation.mjs')]);
      if (!res.ok) throw Error('The proof file is unavailable.');
      setProof(await lib.verifyAllocationVector(await res.json()));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="doc-figure sf-settlement-proof">
      <h3>Replay a Bitcoin purchase and resale</h3>
      <p>
        These transactions were mined on Bitcoin regtest. The matching Solana issuance was signed offline and
        uses an illustrative price. Your browser checks the blocks, transaction signatures, outputs and
        remaining supply.
      </p>
      <button type="button" className="doc-action" disabled={busy} onClick={verify}>
        {busy ? 'Checking blocks…' : 'Verify the Bitcoin trades'}
      </button>
      {error && <p role="alert">{error}</p>}
      {proof && (
        <div role="status">
          <strong>
            {(BigInt(proof.totalUnits) / 10n ** BigInt(proof.decimals)).toLocaleString('en-US')} Bitcoin-side
            units accounted for
          </strong>
          <ol>
            {proof.receipts.map((r, i) => (
              <li key={r.txid}>
                <b>
                  {i === 0 ? 'Purchase' : 'Resale'} ·{' '}
                  {(BigInt(r.delivery.units) / 10n ** BigInt(proof.decimals)).toLocaleString('en-US')} tokens
                </b>
                <span>
                  {Number(r.sellerSats).toLocaleString('en-US')} sats paid · {r.confirmations} confirmations
                  in this snapshot
                </span>
                <code>{r.txid}</code>
              </li>
            ))}
          </ol>
        </div>
      )}
      <a href={file} target="_blank" rel="noreferrer">
        View transactions and blocks ↗
      </a>
    </section>
  );
}

export function HowItWorks() {
  const [path, setPath] = useState('Buy with SOL');
  return (
    <>
      <figure className="doc-figure doc-ownership">
        <figcaption>At the moment of launch</figcaption>
        <strong className="doc-ownership-total">
          1,000,000,000 <small>units total</small>
        </strong>
        <div className="doc-ownership-line" aria-hidden="true">
          <i />
          <i />
        </div>
        <div className="doc-ownership-grid">
          <div>
            <small>Bitcoin</small>
            <strong>500 million</strong>
            <span>The inscription names the opening owner and the exact Solana mint.</span>
          </div>
          <div>
            <small>Solana</small>
            <strong>500 million</strong>
            <span>The mint issues the trading allocation to the Meteora pool at launch.</span>
          </div>
        </div>
      </figure>
      <h2>Why is there only one chart?</h2>
      <p>
        A price candle comes from trades. The Bitcoin inscription records who received the Bitcoin-side
        allocation at launch. Meteora trades the Solana half against wrapped bitcoin (WBTC). Those trades
        supply the chart. A native Bitcoin sale uses that same pool as a price reference. Its Bitcoin
        transaction transfers units between holders and leaves Meteora’s reserves untouched.
      </p>
      <p>
        For example, a pool price of 20 WBTC satoshis per token values 1,000 tokens at 20,000 WBTC satoshis
        before price impact and fees. Paying in SOL adds a conversion rate. A Bitcoin-funded order also has
        bridge costs and a confirmation delay. The final amount you receive is the one in the approved trade.
      </p>
      <h2>Follow a trade</h2>
      <figure className="doc-figure doc-trade-walk">
        <figcaption>From payment to delivery</figcaption>
        <div className="doc-switch" role="group" aria-label="Choose a trade to explain">
          {Object.keys(tracks).map((key) => (
            <button key={key} type="button" aria-pressed={path === key} onClick={() => setPath(key)}>
              {key}
            </button>
          ))}
        </div>
        <ol aria-live="polite">
          {tracks[path].map(([where, action, note]) => (
            <li key={action}>
              <span>{where}</span>
              <strong>{action}</strong>
              <p>{note}</p>
            </li>
          ))}
        </ol>
      </figure>
      <details className="sf-route-evidence">
        <summary>Inspect the trading evidence</summary>
        <p>
          The launch report simulates a v3 issuance on Solana mainnet with a sample Bitcoin checkpoint.
          The SOL trade reports simulate swaps against external pools. The Bitcoin funding report contains
          a signed provider quote. All four simulations ran without spending funds.
        </p>
        <div className="doc-actions">
          {[
            ['launch-mainnet-v3-simulation.json', 'v3 launch simulation'],
            ['atomic-sol-buy-simulation.json', 'SOL purchase'],
            ['atomic-sol-sell-simulation.json', 'Sale for SOL'],
            ['creator-sol-first-buy-simulation.json', 'Creator first buy'],
            ['bitcoin-funding-quote.json', 'BTC funding quote'],
          ].map(([file, label]) => (
            <a key={file} href={new URL('evidence/' + file, document.baseURI).href} target="_blank" rel="noreferrer">
              {label} ↗
            </a>
          ))}
        </div>
      </details>
      <h2>Which supply do I receive?</h2>
      <p>
        Choose <strong>Receive on Solana</strong> to hold SPL tokens. Choose{' '}
        <strong>Receive on Bitcoin</strong> on a native-enabled launch to hold units controlled by a Bitcoin
        output. Both belong to the same mint registration. Satfold verifiers count each allocation once. The
        protocol currently provides no automatic redemption from one side to the other.
      </p>
      <h2>What does “same price” mean?</h2>
      <p>
        For a given WBTC-denominated input and pool snapshot, the Bitcoin buyer is offered the same token
        quantity as the Meteora pool quotes. The Bitcoin transaction records that quantity and the exact price
        in satoshis. Bitcoin mining fees and Solana conversion costs are separate. WBTC can trade away from
        BTC and a later Meteora quote can change. A Bitcoin purchase does not create a second pool or a
        promise of continuous price parity.
      </p>
      <p>
        Satfold rechecks the price, current inventory and signing window before collecting signatures. Once
        both parties sign, a Bitcoin transaction can confirm later. The signed terms still deliver the agreed
        units. A normal UTXO wallet may only display the 1,000 sats at the receiving output. Keep that output
        reserved and keep the order file as the preimage of the on-chain commitment.
      </p>
      <BitcoinSettlementProof />
      <h2>What does a creator buy?</h2>
      <p>
        A creator can enter an optional first buy in SOL. The studio shows the SOL-to-WBTC conversion and the
        expected first-buy tokens. The creator approves the conversion and then the launch transaction that
        includes the first buy. Each signed step has its own receipt. If the launch pauses after conversion,
        the WBTC stays in the creator’s wallet.
      </p>
      <h2>How can I check a coin myself?</h2>
      <ol className="doc-process">
        <li>
          <strong>Open the coin’s Bitcoin receipt.</strong> Choose “View on Bitcoin” and look for the Solana
          mint and pool in the inscription. This distinguishes a real launch from another token with the same
          name.
        </li>
        <li>
          <strong>Check the Solana side.</strong> Follow the mint, issuance and pool links. The verifier
          checks the opening 500M supply, mint authority and launch configuration against finalized Solana
          data.
        </li>
        <li>
          <strong>Check the launch signature.</strong> The owner’s ML-DSA signature covers the registration
          and signed Solana issuance. A detached Bitcoin receipt can also cover the exact Bitcoin commit and
          reveal. Subsequent payments and wallet signatures use their respective networks’ rules.
        </li>
      </ol>
      <div className="doc-actions">
        <a className="doc-action" href="#/mainnet-proof">
          Verify a coin
        </a>
        <a className="doc-action" href="#/docs/curve">
          Explore price formation
        </a>
        <a className="doc-action" href="#/quantum">
          Check a signed example
        </a>
      </div>
    </>
  );
}
