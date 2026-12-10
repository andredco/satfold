import test from 'node:test';
import assert from 'node:assert/strict';
import { MAINNET } from './meteora.mjs';
import { metadataForLaunch, finalizedWalletDeltas, canSubmitReceipt, makeLaunchKeys } from './issuer.mjs';

test('optional public links become bounded inline metadata and preserve the on-chain name and ticker', () => {
  assert.equal(metadataForLaunch({ name: 'Test', symbol: 'TEST' }).uri, '');
  const { uri, json } = metadataForLaunch({
    name: 'Test',
    symbol: 'TEST',
    website: 'https://example.org/x?a=1#b',
  });
  assert.ok(Buffer.byteLength(uri) <= 200);
  assert.equal(decodeURIComponent(uri.split(',')[1]), json);
  assert.equal(JSON.parse(json).external_url, 'https://example.org/x?a=1#b');
  assert.equal(
    metadataForLaunch({ name: 'Test', symbol: 'TEST', website: 'https://example.org/' + 'x'.repeat(200) })
      .uri,
    null,
  );
  assert.throws(
    () => metadataForLaunch({ name: 'Test', symbol: 'TEST', website: 'https://user:pwd@example.org/' }),
    /public HTTPS/,
  );
});
test('receipt reports actual net token changes and network fee from finalized transaction metadata', () => {
  const owner = 'creator',
    mint = 'base',
    wbtc = MAINNET.wbtcMint;
  const row = (owner, mint, amount) => ({ owner, mint, uiTokenAmount: { amount } });
  const tx = {
    meta: {
      fee: 10000,
      preTokenBalances: [row(owner, wbtc, '5100'), row(owner, mint, '1')],
      postTokenBalances: [
        row(owner, wbtc, '5000'),
        row(owner, mint, '701'),
        row('another', mint, '93'),
        row('pool', wbtc, '6000'),
      ],
    },
  };
  assert.deepEqual(finalizedWalletDeltas(tx, owner, mint), {
    base: '700',
    wbtc: '-100',
    feeLamports: '10000',
  });
  assert.equal(finalizedWalletDeltas({ meta: {} }, owner, mint), null);
});
test('an imported or altered wire is ineligible for same-byte resubmission', () => {
  const r = { signature: 'sig', wire: 'a', memo: 'memo' };
  const store = { getItem: () => JSON.stringify(r) };
  assert.equal(canSubmitReceipt(r, store), true);
  assert.equal(canSubmitReceipt({ ...r, wire: 'b' }, store), false);
  assert.equal(canSubmitReceipt(r, { getItem: () => null }), false);
});
