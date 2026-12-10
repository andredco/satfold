import React, { useEffect, useState } from 'react';
import { LaunchRegistry } from './launch-registry.jsx';
import { useLookup, Notice, Fields, External, Export, Panel, Heading, decimal } from './proof-controls.jsx';
const marketExample = 'GkqdcT3tukS2F4jnx66M7TYi6dB8GwBCEtra3RUiYedn';
const account = (address) => 'https://explorer.solana.com/address/' + address;
function Quote({ pool }) {
  const quote = useLookup(),
    q = quote.value;
  function request(e) {
    e.preventDefault();
    const size = e.currentTarget.elements.sizeWbtc.value.trim();
    quote.run(async () => (await import('./meteora-mainnet.mjs')).readWbtcQuote(pool, size));
  }
  return (
    <form onSubmit={request}>
      <label htmlFor="quote-size">Quote a buy in WBTC</label>
      <input id="quote-size" name="sizeWbtc" required inputMode="decimal" placeholder="0.001" />
      <div className="mn-actions">
        <button className="btn secondary" disabled={quote.busy}>
          Get reference quote
        </button>
      </div>
      <Notice job={quote} loading="Quoting the current curve…" />
      {q && (
        <div role="status">
          <Fields
            rows={[
              ['Expected token amount', decimal(q.amountOut, q.baseDecimals)],
              ['Minimum after slippage', decimal(q.minimumAmountOut, q.baseDecimals)],
              ['Slippage allowance', q.slippageBps + ' bps'],
              ['Trading fees', decimal(q.feeAmount, q.feeDecimals) + ' units of ' + q.feeMint],
              ['Slot', q.slot],
            ]}
          />
          <p>
            This quote spends WBTC on Solana. A buyer starting with native Bitcoin first needs a route into
            their Solana wallet.
          </p>
        </div>
      )}
    </form>
  );
}
function Pool({ p }) {
  return (
    <div className="mn-output">
      <h3>{p.wbtcPair ? 'WBTC pair' : 'Other quote asset'}</h3>
      <Fields
        rows={[
          ['Base mint', p.baseMint],
          ['Quote mint', p.quoteMint],
          ['Base reserve', decimal(p.baseReserve, p.baseDecimals)],
          ['Quote reserve', decimal(p.quoteReserve, p.quoteDecimals)],
          ['Pool stage', p.isMigrated ? 'Migrated' : 'Bonding curve'],
          [
            'Template',
            p.approvedTemplate ? 'Matches active template' : 'Outside the active Satfold template',
          ],
          ['Slot', p.slot],
          ['Quote vault', p.quoteVault],
          ['Configuration', p.config],
        ]}
      />
      <div className="mn-actions">
        <External href={account(p.pool)}>Pool account</External>
        <Export file="meteora-mainnet-pool.json" data={p}>
          Download account evidence
        </Export>
      </div>
      {p.wbtcPair && !p.isMigrated && <Quote pool={p.pool} />}
    </div>
  );
}
function PoolInspector({ initial }) {
  const [address, setAddress] = useState(initial || '');
  const network = useLookup(),
    pool = useLookup(),
    n = network.value;
  function refresh() {
    network.run(async () => (await import('./meteora-mainnet.mjs')).readNetworkProof());
  }
  function inspect(a) {
    setAddress(a);
    pool.run(async () => (await import('./meteora-mainnet.mjs')).readPoolProof(a.trim()));
  }
  useEffect(() => {
    refresh();
    if (initial) inspect(initial);
  }, [initial]);
  return (
    <>
      <a className="ld-back" href="#/markets">
        ← All markets
      </a>
      <Heading title="Pool inspector">
        Inspect Meteora pool reserves and price a buy against its bonding curve.
      </Heading>
      <div className="mn-grid">
        <Panel title="Inspect a pool">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              inspect(address);
            }}
          >
            <label htmlFor="pool-address">Solana pool address</label>
            <input
              id="pool-address"
              required
              spellCheck="false"
              placeholder="DBC pool public key"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
            <div className="mn-actions">
              <button className="btn primary" disabled={pool.busy}>
                Read pool
              </button>
            </div>
          </form>
          <div className="mn-examples">
            <button onClick={() => inspect(marketExample)}>Inspect external WBTC pool</button>
          </div>
          <Notice job={pool} loading="Reading pool and reserve accounts…" />
          {pool.value && <Pool p={pool.value} />}
        </Panel>
        <Panel title="Market infrastructure">
          <div data-sol-network role="status">
            <Notice job={network} loading="Reading finalized Solana accounts…" />
            {n && (
              <>
                <strong>Finalized at slot {n.slot.toLocaleString('en-US')}</strong>
                <Fields
                  rows={[
                    ['Meteora program', n.dbcProgram],
                    ['WBTC mint', n.wbtcMint],
                    ['Mint decimals', n.wbtcDecimals],
                  ]}
                />
                <div className="mn-actions">
                  <External href={account(n.dbcProgram)}>Program account</External>
                  <External href={account(n.wbtcMint)}>WBTC mint</External>
                </div>
              </>
            )}
          </div>
          <div className="mn-actions">
            <button className="btn secondary" onClick={refresh} disabled={network.busy}>
              Refresh accounts
            </button>
          </div>
        </Panel>
      </div>
    </>
  );
}

export function Markets({ initial }) {
  if (!initial) return <LaunchRegistry expanded />;
  return <PoolInspector initial={initial === 'inspect' ? '' : initial} />;
}
