import assert from 'node:assert/strict';
import test from 'node:test';
import { buyAccess, hasTradeMint, readBuyQuote } from './buy-routes.mjs';

import { EXAMPLE_MINT } from './market-history.mjs';

const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const wrappedSol = 'So11111111111111111111111111111111111111112';
const bitcoin = 20000000000001;
const solana = 1151111081099710;
const input = { mint, decimals: 6, amount: '.1' };
const jupiter = {
  inputMint: wrappedSol,
  outputMint: mint,
  inAmount: '100000000',
  outAmount: '1234567',
  otherAmountThreshold: '1234500',
  swapMode: 'ExactIn',
};
const route = {
  fromChainId: bitcoin,
  fromAmount: '10000000',
  fromToken: { chainId: bitcoin, address: 'bitcoin', decimals: 8 },
  toChainId: solana,
  toToken: { chainId: solana, address: mint, decimals: 6 },
  toAmount: '1234567',
  toAmountMin: '1234500',
  steps: [{ tool: 'example' }],
};

test('SOL and native Bitcoin previews use the exact amount, network and mint with no destination wallet preset', async () => {
  const sol = await readBuyQuote({ ...input, source: 'SOL' }, async (url) => {
    const params = new URL(url).searchParams;
    assert.equal(params.get('amount'), jupiter.inAmount);
    assert.equal(params.get('inputMint'), wrappedSol);
    assert.equal(params.get('outputMint'), mint);
    assert.equal(params.has('taker'), false);
    return Response.json(jupiter);
  });
  assert.equal(sol.output, jupiter.outAmount);
  const jup = new URL(sol.checkout);
  assert.equal(jup.origin, 'https://jup.ag');
  assert.equal(jup.searchParams.get('buy'), mint);

  const btc = await readBuyQuote({ ...input, source: 'BTC' }, async (url, options) => {
    assert.equal(url, 'https://li.quest/v1/advanced/routes');
    assert.deepEqual(JSON.parse(options.body), {
      fromChainId: bitcoin,
      fromTokenAddress: 'bitcoin',
      fromAmount: route.fromAmount,
      toChainId: solana,
      toTokenAddress: mint,
    });
    return Response.json({ routes: [route] });
  });
  const jumper = new URL(btc.checkout);
  assert.equal(jumper.origin, 'https://jumper.xyz');
  assert.equal(jumper.searchParams.get('fromToken'), 'bitcoin');
  assert.equal(jumper.searchParams.get('fromChain'), String(bitcoin));
  assert.equal(jumper.searchParams.get('toToken'), mint);
  assert.equal(jumper.searchParams.get('toAddress'), null);
  assert.equal(btc.minimum, route.toAmountMin);
});

test('buy flows reject unsupported assets, ambiguous quotes and precision loss', async () => {
  assert.equal(hasTradeMint('not-a-mint'), false);
  assert.equal(hasTradeMint(wrappedSol), false);
  const unavailable = () => {
    throw Error('Unexpected request');
  };
  for (const amount of ['0', '-1', '1e-5', '0.000000001', '99999999999999999999']) {
    await assert.rejects(
      readBuyQuote({ ...input, source: 'BTC', amount }, unavailable),
      /amount|decimal|limit/,
    );
  }
  await assert.rejects(
    readBuyQuote({ ...input, source: 'SOL' }, () => Response.json({ ...jupiter, outputMint: wrappedSol })),
    /differs/,
  );
  await assert.rejects(
    readBuyQuote({ ...input, source: 'SOL' }, () =>
      Response.json({ ...jupiter, otherAmountThreshold: '2000000' }),
    ),
    /invalid minimum/,
  );
  for (const altered of [
    { ...route, fromAmount: '1' },
    { ...route, toChainId: 1 },
    { ...route, toToken: { ...route.toToken, address: wrappedSol } },
    { ...route, toToken: { ...route.toToken, decimals: 9 } },
  ]) {
    await assert.rejects(
      readBuyQuote({ ...input, source: 'BTC' }, () => Response.json({ routes: [altered] })),
      /do not match/,
    );
  }
  await assert.rejects(
    readBuyQuote({ ...input, source: 'BTC' }, () => Response.json({ routes: [] })),
    /No native Bitcoin route/,
  );
});

test('only the pinned external mint and decimals can preview, and its quotes have no checkout', async () => {
  const example = { mint: EXAMPLE_MINT, decimals: 8, quoteOnly: true, verified: false };
  assert.equal(buyAccess(example), 'preview');
  assert.equal(buyAccess({ ...example, verified: true }), 'preview');
  assert.equal(buyAccess({ ...example, decimals: 6 }), 'closed');
  assert.equal(buyAccess({ ...example, mint }), 'closed');
  assert.equal(buyAccess({ ...example, verified: true, quoteOnly: false }), 'closed');
  assert.equal(buyAccess({ mint, decimals: 6, verified: true }), 'trade');
  for (const source of ['SOL', 'BTC']) {
    const preview = await readBuyQuote({ ...example, source, amount: '.1' }, () =>
      Response.json(
        source === 'SOL'
          ? { ...jupiter, outputMint: EXAMPLE_MINT }
          : { routes: [{ ...route, toToken: { chainId: solana, address: EXAMPLE_MINT, decimals: 8 } }] },
      ),
    );
    assert.equal(preview.checkout, undefined);
    assert.equal(preview.output, '1234567');
  }
});

test('route receipts distinguish provider fees from actual market pool evidence', async () => {
  const sol = await readBuyQuote({ ...input, source: 'SOL' }, () =>
    Response.json({
      ...jupiter,
      feeBps: 10,
      priceImpact: -100,
      priceImpactPct: '-1',
      outUsdValue: 0,
      requestId: 'observed-order',
      routePlan: [
        { swapInfo: { label: 'Meteora', ammKey: 'actual pool', inputMint: wrappedSol, outputMint: mint } },
      ],
    }),
  );
  assert.equal(sol.steps[0].pool, 'actual pool');
  assert.equal(sol.providerFeeBps, 10);
  assert.equal(sol.priceImpact, undefined);
  assert.equal(sol.quoteId, 'observed-order');
  const btc = await readBuyQuote({ ...input, source: 'BTC' }, () =>
    Response.json({
      routes: [
        {
          ...route,
          id: 'observed-route',
          gasCostUSD: '1.07',
          steps: [
            {
              tool: 'bridge',
              estimate: {
                feeCosts: [
                  { name: 'Bridge', amount: '500', included: true, token: { decimals: 8, symbol: 'BTC' } },
                ],
              },
            },
          ],
        },
      ],
    }),
  );
  assert.equal(btc.quoteId, 'observed-route');
  assert.equal(btc.networkUsd, '1.07');
  assert.deepEqual(btc.feeItems, [
    { name: 'Bridge', amount: '500', decimals: 8, symbol: 'BTC', included: true },
  ]);
});
