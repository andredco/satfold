import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBitcoinCommand } from './bitcoin-terminal-commands.mjs';
import { BITCOIN_GENESIS, getBitcoinMempool, getRecentBitcoinBlocks, getBitcoinFeeEstimates } from './bitcoin.mjs';

test('terminal commands preserve record deep links and restrict user input to defined reads', () => {
  const id = 'ab'.repeat(32);
  assert.deepEqual(parseBitcoinCommand(' 123 '), { command: 'block', argument: '123' });
  assert.deepEqual(parseBitcoinCommand(id.toUpperCase()), { command: 'lookup', argument: id });
  assert.deepEqual(parseBitcoinCommand(id + 'i10'), { command: 'inscription', argument: id + 'i10' });
  assert.deepEqual(parseBitcoinCommand('VERIFY ' + id + 'i0'), { command: 'verify', argument: id + 'i0' });
  assert.deepEqual(parseBitcoinCommand('fees'), { command: 'fees' });
  for (const text of ['fees something', 'unknown', 'block foo', 'tx', 'verify 12', 'tip extra words', 'x'.repeat(151)])
    assert.throws(() => parseBitcoinCommand(text));
});

test('network estimates and linked blocks validate the provider response', async () => {
  const a = 'ab'.repeat(32), b = 'cd'.repeat(32);
  const blocks = [
    { id:a, previousblockhash:b, height:42, tx_count:431, weight:3500000, timestamp:123123 },
    { id:b, height:41, tx_count:322, weight:1234567, timestamp:121000 },
  ];
  const pool = { count:4000, vsize:2000000, total_fee:5500000 };
  const fees = {1:2.1, 3:0.8, 6:0.7, 144:0.5};
  const fetchImpl = async url => {
    const path = new URL(url).pathname;
    if (path.endsWith('/block-height/0')) return new Response(BITCOIN_GENESIS);
    return Response.json(path.endsWith('/blocks') ? blocks : path.endsWith('/mempool') ? pool : fees);
  };
  assert.equal((await getRecentBitcoinBlocks({fetchImpl})).blocks[0].hash, a);
  assert.equal((await getBitcoinMempool({fetchImpl})).vbytes, pool.vsize);
  assert.equal((await getBitcoinFeeEstimates({fetchImpl})).estimates[1].rate, 0.8);
  blocks[0].previousblockhash = a;
  pool.vsize = -1;
  fees[3] = null;
  await assert.rejects(getRecentBitcoinBlocks({fetchImpl}), /discontinuous/);
  await assert.rejects(getBitcoinMempool({fetchImpl}), /Invalid Bitcoin mempool/);
  await assert.rejects(getBitcoinFeeEstimates({fetchImpl}), /Invalid fee estimate/);
});
