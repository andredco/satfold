import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Block, Transaction } from 'bitcoinjs-lib';
import {
  BITCOIN_GENESIS, findBitcoinEnvelopes, getBitcoinBlock, getBitcoinTransaction,
  verifyBitcoinHeader, verifyBitcoinInclusion, verifyBitcoinWitness,
} from './bitcoin.mjs';

const coinbase = '4a5e1e4baab89f3a32518a88c31bc87f618f76673e2cc77ab2127b7afdeda33b';
const genesisHeader = '01000000' + '00'.repeat(32) + Buffer.from(coinbase, 'hex').reverse().toString('hex') +
  '29ab5f49ffff001d1dac2b7c';
const fixture = JSON.parse(await readFile(new URL('../public/evidence/02-genesis.json', import.meta.url), 'utf8'));

test('mainnet genesis header and Merkle inclusion are independently checked', () => {
  const header = verifyBitcoinHeader(genesisHeader, BITCOIN_GENESIS);
  assert.equal(header.merkleRoot, coinbase);
  const block = { height: 0, txCount: 1, merkleRoot: header.merkleRoot };
  verifyBitcoinInclusion(coinbase, { block_height: 0, pos: 0, merkle: [] }, block);
  assert.throws(() => verifyBitcoinInclusion('ab'.repeat(32), { block_height: 0, pos: 0, merkle: [] }, block), /Merkle root/);
  assert.throws(() => verifyBitcoinInclusion(coinbase, { block_height: 0, pos: 1, merkle: [] }, block), /Merkle proof/);
  assert.throws(() => verifyBitcoinHeader(genesisHeader.replace('29ab5f49', '29ab5f48'), BITCOIN_GENESIS), /proof of work/);
  // An easily-mined regtest header must not be accepted as a mainnet header.
  assert.throws(() => verifyBitcoinHeader(fixture.blockHex.slice(0, 160), fixture.blockHash), /proof of work/);
});

test('witness commitment rejects altered inscription bytes even though the txid is unchanged', () => {
  const raw = Buffer.from(fixture.blockHex, 'hex');
  const tx = Transaction.fromHex(fixture.rawHex);
  const info = { blockHash: fixture.blockHash, txCount: Block.fromBuffer(raw).transactions.length };
  const proof = { pos: fixture.index };
  verifyBitcoinWitness(raw, tx, info, proof);
  const [inscription] = findBitcoinEnvelopes(tx);
  assert.equal(inscription.contentType, 'application/json');
  assert.equal(inscription.canonicalEnvelope, true);
  assert.equal(JSON.parse(new TextDecoder().decode(inscription.body)).protocol, 'kilnmark/0.1');
  tx.ins[0].witness[1][50] ^= 1;
  assert.equal(tx.getId(), fixture.id);
  assert.throws(() => verifyBitcoinWitness(raw, tx, info, proof), /witness commitment/);
  const mutated = Block.fromBuffer(raw);
  mutated.transactions[fixture.index].ins[0].witness[1][50] ^= 1;
  assert.equal(mutated.getId(), fixture.blockHash);
  assert.throws(() => verifyBitcoinWitness(mutated.toBuffer(), tx, info, proof), /witness commitment/);
});

test('noncanonical envelope fields, key-path and annex data are not eligible as mainnet launch evidence', () => {
  const tx = Transaction.fromHex(fixture.rawHex);
  const validStack = tx.ins[0].witness;
  const control = validStack.at(-1);
  // OP_1 and a one-byte pushed 0x01 are distinct in the ord wire format.
  const script = Buffer.from('0063036f726451016100016268', 'hex');
  tx.ins[0].witness = [script, control, Buffer.from('506f7264','hex')];
  const [pushnum] = findBitcoinEnvelopes(tx);
  assert.equal(pushnum.contentType, 'a');
  assert.equal(pushnum.canonicalEnvelope, false);
  tx.ins[0].witness = [script, Buffer.from('506f7264','hex')];
  assert.deepEqual(findBitcoinEnvelopes(tx), []);
  tx.ins[0].witness = [script, Buffer.alloc(10,192)];
  assert.deepEqual(findBitcoinEnvelopes(tx), []);
});

function fixtureProvider(overrides = {}) {
  return async (url) => {
    const p = new URL(url), path = p.pathname.slice(4);
    const result = overrides[p.host + path] ?? {
      ['/block-height/0']: BITCOIN_GENESIS, ['/blocks/tip/height']: '500',
      ['/block/' + BITCOIN_GENESIS]: JSON.stringify({ id: BITCOIN_GENESIS, height: 0, tx_count: 1, merkle_root: coinbase }),
      ['/block/' + BITCOIN_GENESIS + '/header']: genesisHeader,
    }[path];
    if (result instanceof Response) return result.clone();
    return new Response(result || '', { status: result === undefined ? 404 : 200 });
  };
}
test('two agreeing active-chain sources corroborate a block; divergence fails closed', async () => {
  const block = await getBitcoinBlock(0, { fetchImpl: fixtureProvider() });
  assert.equal(block.crossChecked, true);
  assert.equal(block.confirmations, 501);
  const unavailable = new Response('', { status: 503 });
  const fallback = await getBitcoinBlock(0, { fetchImpl: fixtureProvider({ 'mempool.space/block-height/0': unavailable }) });
  assert.equal(fallback.crossChecked, false);
  assert.deepEqual(fallback.sources, ['https://blockstream.info/api']);
  const fork = { 'blockstream.info/block-height/0': 'ff'.repeat(32) };
  await assert.rejects(getBitcoinBlock(0, {fetchImpl: fixtureProvider(fork)}), /disagree/);
  await assert.rejects(getBitcoinTransaction('a%2f', {}), /transaction ID/);
});
