import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Psbt, Transaction } from 'bitcoinjs-lib';
import * as ecc from '@bitcoinerlab/secp256k1';
import { decodeLaunchInscription } from './profile.mjs';
import {
  allocationBinding,
  allocationCommitment,
  verifyAllocationVector,
  verifyInventoryBinding,
  prepareAllocationFill,
  validateAllocationPsbt,
  verifyAllocationFill,
} from './bitcoin-allocation.mjs';
const vector = JSON.parse(
  await readFile(new URL('../public/evidence/bitcoin-allocation-settlement.json', import.meta.url), 'utf8'),
);
const { manifest } = decodeLaunchInscription(Buffer.from(vector.genesis.inscription));
const inventory = verifyInventoryBinding({ manifest, rawTransaction: vector.binding.rawTransaction });
const first = vector.fills[0],
  args = {
    inventory,
    fill: first.fill,
    rawTransaction: first.rawTransaction,
    funding: first.funding,
    settlementHeight: first.blockHeight,
  };
test('native Bitcoin purchase and holder resale conserve all 500M units on the independently replayed regtest chain', async () => {
  const r = await verifyAllocationVector(vector);
  assert.equal(r.totalUnits, '500000000000000');
  assert.deepEqual(
    r.receipts.map((x) => [x.delivery.units, x.sellerSats, x.feeSats, x.confirmations]),
    [
      ['1000000000', '100000', '1200', 12],
      ['250000000', '25000', '1200', 6],
    ],
  );
  assert.equal(r.balances.length, 3);
  const omitted = { ...vector, fills: [first] };
  await assert.rejects(verifyAllocationVector(omitted), /undeclared spend/);
  await assert.rejects(
    verifyAllocationVector({ ...vector, activityBlocks: vector.activityBlocks.slice(1) }),
    /Incomplete Bitcoin spend/,
  );
  await assert.rejects(verifyAllocationVector({ ...vector, fills: [first, first] }), /block order/);
});
test('pre-existing or duplicated mints cannot attach this native supply after launch', () => {
  for (const change of [
    { protocol: 'satfold/dbc-2' },
    { mint: manifest.creator },
    { bitcoinInventory: manifest.bitcoinInventory.replace(':0', ':1') },
    { cap: '7' },
  ])
    assert.throws(() =>
      verifyInventoryBinding({
        manifest: { ...manifest, ...change },
        rawTransaction: vector.binding.rawTransaction,
      }),
    );
});
test('expiry stops new signatures, while a fully signed late payment still delivers', () => {
  const psbt = prepareAllocationFill({ ...first.fill, inventory, funding: first.funding });
  assert(
    validateAllocationPsbt({ ...args, psbtBase64: psbt.psbtBase64, currentHeight: first.fill.expiryHeight }),
  );
  assert.throws(
    () =>
      validateAllocationPsbt({
        ...args,
        psbtBase64: psbt.psbtBase64,
        currentHeight: first.fill.expiryHeight + 1,
      }),
    /expired/,
  );
  const receipt = verifyAllocationFill({ ...args, settlementHeight: first.fill.expiryHeight + 2 });
  assert.equal(receipt.late, true);
  assert.equal(receipt.delivery.units, first.fill.units);
  assert.throws(
    () => verifyAllocationFill({ ...args, settlementHeight: first.fill.quoteHeight - 1 }),
    /predates/,
  );
});
test('settlement verifies every previous amount, signatures, allocation, fees and the full output map', () => {
  for (const change of [
    { units: '999' },
    { feeSats: '1300' },
    { buyerVout: 1 },
    { rateDenominator: '9999' },
    { maxPaymentSats: '500' },
    { quoteSlot: 0 },
  ])
    assert.throws(() => verifyAllocationFill({ ...args, fill: { ...args.fill, ...change } }));
  const tx = Transaction.fromHex(first.rawTransaction);
  tx.outs[0].value -= 1n;
  assert.throws(() => verifyAllocationFill({ ...args, rawTransaction: tx.toHex() }), /outputs|payment/);
  const differentSig = Transaction.fromHex(first.rawTransaction);
  differentSig.ins[1].witness[0][13] ^= 1;
  assert.throws(() => verifyAllocationFill({ ...args, rawTransaction: differentSig.toHex() }), /signature/);
  const duplicate = [...first.funding, ...first.funding];
  assert.throws(() => prepareAllocationFill({ ...first.fill, inventory, funding: duplicate }), /reused/);
  const purchase = verifyAllocationFill(args);
  assert.throws(
    () =>
      prepareAllocationFill({
        ...first.fill,
        inventory: purchase.nextInventory,
        funding: [{ rawTransaction: first.rawTransaction, vout: 0 }],
      }),
    /reused|carrier/,
  );
  const wrongFee = prepareAllocationFill({
    ...first.fill,
    inventory,
    funding: first.funding,
    feeSats: '1300',
  });
  assert.throws(
    () =>
      validateAllocationPsbt({
        ...args,
        psbtBase64: wrongFee.psbtBase64,
        currentHeight: first.fill.quoteHeight,
      }),
    /differ/,
  );
  const source = prepareAllocationFill({ ...first.fill, inventory, funding: first.funding }),
    bad = Psbt.fromBase64(source.psbtBase64);
  bad.updateInput(1, { sighashType: Transaction.SIGHASH_NONE });
  assert.throws(
    () =>
      validateAllocationPsbt({ ...args, psbtBase64: bad.toBase64(), currentHeight: first.fill.quoteHeight }),
    /policy/,
  );
  const signed = Psbt.fromBase64(source.psbtBase64),
    [signature, pubkey] = Transaction.fromHex(first.rawTransaction).ins[1].witness;
  signed.updateInput(1, { partialSig: [{ signature, pubkey }] });
  assert(
    validateAllocationPsbt({ ...args, psbtBase64: signed.toBase64(), currentHeight: first.fill.quoteHeight }),
  );
});
test('Taproot default and ALL signatures transfer the final units with no inventory change', () => {
  const keys = [11, 13].map((n) => Buffer.alloc(32, n));
  const scripts = keys.map(
    (k) => '5120' + Buffer.from(ecc.pointFromScalar(k, true).slice(1)).toString('hex'),
  );
  const rawParent = (scriptHex, value, tag) => {
    const tx = new Transaction();
    tx.addInput(Buffer.alloc(32, tag), 1);
    tx.addOutput(Buffer.from(scriptHex, 'hex'), value);
    return tx;
  };
  const bind = rawParent(scripts[0], 1000n, 17);
  bind.addOutput(
    Buffer.from(allocationCommitment(allocationBinding({ ...manifest, ownerScript: scripts[0] })), 'hex'),
    0n,
  );
  const inventory = verifyInventoryBinding({
    manifest: { ...manifest, bitcoinInventory: bind.getId() + ':0' },
    rawTransaction: bind.toHex(),
  });
  const funding = [{ rawTransaction: rawParent(scripts[1], 1000000n, 29).toHex(), vout: 0 }];
  const offer = prepareAllocationFill({
    inventory,
    funding,
    buyerScript: scripts[1],
    units: inventory.units,
    rateNumerator: '1',
    rateDenominator: '1000000000',
    quoteSlot: 5,
    quoteHeight: 7,
    expiryHeight: 9,
    maxPaymentSats: '500000',
    feeSats: '1000',
  });
  assert.equal(offer.fill.inventoryVout, null);
  const psbt = Psbt.fromBase64(offer.psbtBase64),
    tx = Transaction.fromBuffer(psbt.data.globalMap.unsignedTx.toBuffer());
  for (const [i, hashType] of [Transaction.SIGHASH_DEFAULT, Transaction.SIGHASH_ALL].entries()) {
    const hash = tx.hashForWitnessV1(
      i,
      scripts.map((s) => Buffer.from(s, 'hex')),
      [1000n, 1000000n],
      hashType,
    );
    const sig = Buffer.from(ecc.signSchnorr(hash, keys[i]));
    const bytes = hashType ? Buffer.concat([sig, Buffer.from([hashType])]) : sig;
    psbt.updateInput(i, { tapKeySig: bytes });
    tx.setWitness(i, [bytes]);
  }
  assert(
    validateAllocationPsbt({
      inventory,
      funding,
      fill: offer.fill,
      psbtBase64: psbt.toBase64(),
      currentHeight: 7,
    }),
  );
  const result = verifyAllocationFill({
    inventory,
    funding,
    fill: offer.fill,
    rawTransaction: tx.toHex(),
    settlementHeight: 8,
  });
  assert.equal(result.nextInventory, null);
  assert.equal(result.delivery.units, inventory.units);
  tx.setWitness(1, [
    Buffer.concat([tx.ins[1].witness[0].slice(0, 64), Buffer.from([Transaction.SIGHASH_NONE])]),
  ]);
  assert.throws(
    () =>
      verifyAllocationFill({
        inventory,
        funding,
        fill: offer.fill,
        rawTransaction: tx.toHex(),
        settlementHeight: 8,
      }),
    /Taproot signature/,
  );
});
