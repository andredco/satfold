import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { Psbt, Transaction } from 'bitcoinjs-lib';
import { decodeLaunchInscription } from './profile.mjs';
import { prepareAllocationFill, verifyInventoryBinding } from './bitcoin-allocation.mjs';
import { acceptOrderSignature, assertBuyerSignature, checkReference } from './bitcoin-checkout.mjs';
import { createBitcoinOrders } from '../server/bitcoin-orders.mjs';

test('a buyer and seller exchange the exact mined allocation order through the directory, with standalone recovery', async () => {
  const v = JSON.parse(
    await readFile(new URL('../public/evidence/bitcoin-allocation-settlement.json', import.meta.url)),
  );
  const { manifest } = decodeLaunchInscription(Buffer.from(v.genesis.inscription));
  const inventory = verifyInventoryBinding({ manifest, rawTransaction: v.binding.rawTransaction });
  const { fill, funding, rawTransaction } = v.fills[0];
  const { psbtBase64 } = prepareAllocationFill({ ...fill, inventory, funding });
  const order = {
    format: 'satfold/bitcoin-order/1',
    mint: manifest.mint,
    inscriptionId: v.genesis.bitcoin.inscriptionId,
    fill,
    funding,
    inventory,
    psbtBase64,
  };
  const tx = Transaction.fromHex(rawTransaction);
  function withSignature(base, i) {
    const p = Psbt.fromBase64(base),
      w = tx.ins[i].witness;
    p.updateInput(
      i,
      w.length === 1 ? { tapKeySig: w[0] } : { partialSig: [{ pubkey: w[1], signature: w[0] }] },
    );
    return p.toBase64();
  }
  assert.throws(() => assertBuyerSignature(order));
  const buyer = acceptOrderSignature(
    order,
    withSignature(psbtBase64, 1),
    'buyer',
    inventory,
    fill.quoteHeight,
  );
  const finalizedBuyer = Psbt.fromBase64(withSignature(psbtBase64, 1));
  finalizedBuyer.finalizeInput(1);
  const restored = acceptOrderSignature(
    order,
    finalizedBuyer.toBase64(),
    'buyer',
    inventory,
    fill.quoteHeight,
  );
  assert.equal(restored.order.psbtBase64, buyer.order.psbtBase64);
  const seller = acceptOrderSignature(
    buyer.order,
    withSignature(buyer.order.psbtBase64, 0),
    'seller',
    inventory,
    fill.quoteHeight,
  );
  assert.equal(seller.raw, rawTransaction);
  assert.equal(seller.delivery.txid, tx.getId());
  assert.throws(() =>
    acceptOrderSignature(
      { ...order, fill: { ...fill, units: '1' } },
      withSignature(psbtBase64, 1),
      'buyer',
      inventory,
      fill.quoteHeight,
    ),
  );
  assert.throws(() =>
    acceptOrderSignature(order, withSignature(psbtBase64, 1), 'buyer', inventory, fill.expiryHeight + 1),
  );
  const root = await mkdtemp(join(tmpdir(), 'satfold-order-'));
  const api = createBitcoinOrders(root, { bitcoinGenesis: inventory.bitcoinGenesis });
  const server = createServer(api);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + server.address().port,
    endpoint = origin + '/api/mainnet/bitcoin-orders';
  const post = (o) =>
    fetch(endpoint, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(o),
    });
  try {
    assert.equal((await post({ order })).status, 400);
    assert.equal((await post(buyer)).status, 200);
    assert.equal((await post({ order: buyer.order, signed: seller.raw })).status, 200);
    assert.deepEqual(await (await fetch(endpoint + '?txid=' + tx.getId())).json(), buyer.order);
    const [row] = await (await fetch(endpoint + '?mint=' + manifest.mint)).json();
    assert.equal(row.txid, tx.getId());
    const invalid = tx.clone();
    invalid.ins[0].witness[0] = new Uint8Array(64);
    assert.equal((await post({ order: buyer.order, signed: invalid.toHex() })).status, 400);
  } finally {
    await new Promise((r) => server.close(r));
    api.close();
    await rm(root, { recursive: true, force: true });
  }
});
test('native Bitcoin quotes require the registered mint, pool and exact WBTC denomination', () => {
  const e = { mint: 'M', pool: 'P', config: 'C', configHash: 'H', quoteMint: 'W', decimals: 6 };
  const q = {
    pool: 'P',
    baseMint: 'M',
    config: 'C',
    configHash: 'H',
    quoteMint: 'W',
    baseDecimals: 6,
    quoteDecimals: 8,
    slot: 100,
    amountIn: '1000',
    amountOut: '1000000',
  };
  checkReference(e, q);
  for (const k of ['quoteMint', 'quoteDecimals', 'baseMint', 'pool', 'configHash', 'slot'])
    assert.throws(() => checkReference(e, { ...q, [k]: null }));
});
