import test from 'node:test';
import assert from 'node:assert/strict';
import {
  firstBuyUnits,
  formatFirstBuy,
  fundingIntent,
  persistFunding,
  loadFunding,
  fundingForLaunch,
  lockFunding,
  findFunding,
} from './creator-first-buy.mjs';
import { checkedFields, restoreExport } from '../web/launch-draft.mjs';
const draft = {
  name: 'First',
  symbol: 'FST',
  website: '',
  description: '',
  feeBps: 100,
  firstBuySol: '0.00000001',
  fundingId: crypto.randomUUID(),
};
const pin = { config: 'config', configHash: 'abc' };
const store = () => {
  const map = new Map();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, v),
    key: (i) => [...map.keys()][i],
    get length() {
      return map.size;
    },
  };
};
test('SOL first-buy funding parses exact lamports and preserves old WBTC drafts', async () => {
  assert.equal(firstBuyUnits('0.000000010', 9, 'SOL'), 10n);
  assert.equal(formatFirstBuy('10', 9), '0.00000001');
  for (const value of ['1e-8', '-0.1', '0.0000000001', '18446744074'])
    assert.throws(() => firstBuyUnits(value, 9, 'SOL'));
  assert.throws(() => checkedFields({ ...draft, firstBuyWbtc: '0.2' }), /one funding/);
  const old = await restoreExport(
    new Blob([
      JSON.stringify({
        ...draft,
        fundingId: undefined,
        network: 'mainnet',
        stage: 'unsigned-draft',
        firstBuySol: undefined,
        firstBuyWbtc: '0.00000007',
      }),
    ]),
  );
  assert.equal(old.fields.firstBuyWbtc, '0.00000007');
  assert.equal(old.fields.firstBuySol, '0');
  assert.ok(old.fields.fundingId);
});
test('signed creator funding survives reload, rejects duplicate signatures and funds only a confirmed bounded ATA delta', () => {
  const s = store(),
    intent = fundingIntent(draft, 'wallet', pin),
    review = {
      inputRaw: '10',
      owner: 'wallet',
      quotedOutRaw: '51',
      minimumOutRaw: '48',
      direction: 'buy',
      kind: 'conversion',
    };
  const receipt = { ...review, signature: 'sig' };
  persistFunding(intent, review, receipt, null, s, draft);
  const saved = loadFunding(intent, s);
  const legacy = structuredClone(saved);
  delete legacy.intent.inventory;
  s.setItem(s.key(0), JSON.stringify(legacy));
  assert.equal(loadFunding(intent, s).receipt.signature, 'sig');
  assert.throws(() => loadFunding({ ...intent, inventory: 'abc:0' }, s), /different/);
  assert.equal(findFunding(s)[0].draft.firstBuySol, '0.00000001');
  assert.throws(() => loadFunding({ ...intent, inputRaw: '11' }, s), /different/);
  assert.throws(
    () => persistFunding(intent, review, { ...receipt, signature: 'again' }, null, s),
    /already saved/,
  );
  assert.throws(() => fundingForLaunch(saved, { status: 'pending' }), /finalize/);
  assert.throws(() => fundingForLaunch(saved, { status: 'finalized', receivedRaw: '47' }), /minimum/);
  for (const [received, used] of [
    ['49', '49'],
    ['51', '51'],
    ['60', '51'],
  ]) {
    const funded = fundingForLaunch(saved, { status: 'finalized', receivedRaw: received, slot: 27 });
    assert.equal(funded.spendRaw, used);
    assert.equal(firstBuyUnits(funded.firstBuyWbtc, 8, 'WBTC'), BigInt(used));
  }
});
test('concurrent creator funding sessions refuse a second signing prompt', async () => {
  const id = crypto.randomUUID();
  let prompted = false;
  await assert.rejects(
    lockFunding(
      id,
      () => {
        prompted = true;
      },
      { request: async (k, opts, cb) => cb(null) },
    ),
    /another tab/,
  );
  assert.equal(prompted, false);
});
