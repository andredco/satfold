// The native Bitcoin allocation is an opt-in application-level UTXO ledger.
import { Buffer } from 'buffer';
import { Block, Psbt, Transaction, crypto, initEccLib, payments, script } from 'bitcoinjs-lib';
import * as ecc from '@bitcoinerlab/secp256k1';
import { PublicKey } from '@solana/web3.js';
import { MAINNET_SUPPLY } from './preset.mjs';

initEccLib(ecc);
export const NATIVE_ALLOCATION_PROFILE = 'satfold/dbc-3';
export const ALLOCATION_VECTOR_SCOPE = 'real Bitcoin regtest settlement / signed offline Solana issuance';
const postage = 1000n;
const paymentDust = 546n;
const maxMoney = 2100000000000000n;
const regtestGenesis = '0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206';
const hex = (value) => Buffer.from(value).toString('hex');
const bytes = (value) => Buffer.from(value, 'hex');
const inputId = (input) => hex(Buffer.from(input.hash).reverse()) + ':' + input.index;
function check(ok, message) {
  if (!ok) throw Error(message);
}
function decimal(value, maximum = maxMoney) {
  check(
    typeof value === 'string' && /^(?:0|[1-9][0-9]{0,99})$/.test(value),
    'Amounts must be canonical decimal strings.',
  );
  const n = BigInt(value);
  check(maximum === null || n <= maximum, 'Amount exceeds the allocation or Bitcoin monetary limit.');
  return n;
}
function number(value) {
  return Number.isSafeInteger(value) && value >= 0;
}
function owner(scriptHex) {
  check(
    typeof scriptHex === 'string' && /^(?:0014[0-9a-f]{40}|5120[0-9a-f]{64})$/.test(scriptHex),
    'Native ownership requires a P2WPKH or P2TR output script.',
  );
  if (scriptHex.startsWith('5120'))
    check(ecc.isXOnlyPoint(bytes(scriptHex.slice(4))), 'Invalid Taproot ownership key.');
  return scriptHex;
}
function wire(raw) {
  check(
    typeof raw === 'string' &&
      raw.length > 0 &&
      raw.length <= 8000000 &&
      raw.length % 2 === 0 &&
      /^[0-9a-f]+$/.test(raw),
    'Invalid Bitcoin transaction bytes.',
  );
  const tx = Transaction.fromHex(raw);
  check(tx.toHex() === raw && tx.weight() <= 4000000, 'Noncanonical Bitcoin transaction.');
  return tx;
}
function canonical(record) {
  check(record && typeof record === 'object' && !Array.isArray(record), 'Expected an allocation record.');
  return JSON.stringify(
    Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, record[key]]),
    ),
  );
}
export function allocationCommitment(record) {
  return hex(script.compile([script.OPS.OP_RETURN, crypto.sha256(Buffer.from(canonical(record)))]));
}
export function allocationBinding({ bitcoinGenesis, mint, ownerScript }) {
  check(
    typeof bitcoinGenesis === 'string' &&
      /^[0-9a-f]{64}$/.test(bitcoinGenesis) &&
      new PublicKey(mint).toBase58() === mint,
    'Invalid binding network or Solana mint.',
  );
  return {
    kind: 'satfold/inventory/1',
    bitcoinGenesis,
    mint,
    ownerScript: owner(ownerScript),
    units: MAINNET_SUPPLY.bitcoinAllocation,
    inventoryVout: 0,
    postageSats: String(postage),
  };
}
export function verifyInventoryBinding({ manifest, rawTransaction }) {
  check(
    manifest?.protocol === NATIVE_ALLOCATION_PROFILE &&
      manifest.cap === MAINNET_SUPPLY.cap &&
      manifest.solanaAllocation === MAINNET_SUPPLY.solanaAllocation &&
      manifest.decimals === MAINNET_SUPPLY.decimals,
    'The original issuance must opt in to native Bitcoin inventory.',
  );
  const tx = wire(rawTransaction),
    outpoint = tx.getId() + ':0';
  check(
    !tx.isCoinbase() &&
      tx.ins.length > 0 &&
      tx.outs.length >= 2 &&
      tx.outs[0].value === postage &&
      manifest.bitcoinInventory === outpoint,
    'The original manifest does not bind this 1,000-sat inventory outpoint.',
  );
  const rec = allocationBinding({
    bitcoinGenesis: manifest.bitcoinGenesis,
    mint: manifest.mint,
    ownerScript: hex(tx.outs[0].script),
  });
  check(
    tx.outs[1].value === 0n &&
      hex(tx.outs[1].script) === allocationCommitment(rec) &&
      tx.outs.filter((out) => out.script[0] === script.OPS.OP_RETURN).length === 1,
    'Binding transaction does not commit uniquely to this mint and owner.',
  );
  return {
    bitcoinGenesis: rec.bitcoinGenesis,
    mint: rec.mint,
    outpoint,
    ownerScript: rec.ownerScript,
    units: rec.units,
    postageSats: String(postage),
    rawTransaction,
    protectedOutpoints: [],
    depth: 0,
  };
}
function previous(raw, index) {
  const tx = wire(raw);
  check(number(index) && index < tx.outs.length, 'Previous Bitcoin output does not exist.');
  const output = tx.outs[index];
  return {
    txid: tx.getId(),
    index,
    ref: tx.getId() + ':' + index,
    script: output.script,
    value: output.value,
    raw,
  };
}
function fillPlan({
  inventory,
  funding,
  buyerScript,
  units,
  rateNumerator,
  rateDenominator,
  quoteSlot,
  quoteHeight,
  expiryHeight,
  maxPaymentSats,
  feeSats,
}) {
  check(
    inventory && Array.isArray(funding) && funding.length >= 1 && funding.length <= 32,
    'Select verified inventory and 1–32 Bitcoin funding outputs.',
  );
  check(
    number(quoteSlot) &&
      quoteSlot > 0 &&
      number(quoteHeight) &&
      number(expiryHeight) &&
      expiryHeight >= quoteHeight &&
      expiryHeight < 500000000,
    'Invalid finalized quote slot or Bitcoin quote height.',
  );
  owner(buyerScript);
  const remaining = decimal(inventory.units, BigInt(MAINNET_SUPPLY.bitcoinAllocation)),
    quantity = decimal(units, remaining);
  const numerator = decimal(rateNumerator, null),
    denominator = decimal(rateDenominator, null),
    fee = decimal(feeSats),
    ceiling = decimal(maxPaymentSats);
  check(
    quantity > 0n && numerator > 0n && denominator > 0n && fee > 0n,
    'Quantity, rate and miner fee must be positive.',
  );
  const sellerSats = (quantity * numerator + denominator - 1n) / denominator;
  check(
    sellerSats >= paymentDust && sellerSats !== postage && sellerSats <= ceiling,
    'Seller payment must meet dust policy, avoid reserved 1,000-sat postage and stay within the quoted maximum.',
  );
  const inventoryVout = Number(inventory.outpoint.split(':')[1]);
  const first = previous(inventory.rawTransaction, inventoryVout);
  check(
    first.ref === inventory.outpoint &&
      first.value === postage &&
      hex(first.script) === owner(inventory.ownerScript),
    'Inventory continuation differs from its previous transaction.',
  );
  const inputs = [first, ...funding.map((item) => previous(item.rawTransaction, item.vout))];
  const protectedRefs = new Set(inventory.protectedOutpoints);
  const seen = new Set();
  let total = 0n;
  for (const [index, input] of inputs.entries()) {
    check(
      !seen.has(input.ref) && !protectedRefs.has(input.ref),
      'A spent or allocated output cannot be reused as funding.',
    );
    seen.add(input.ref);
    if (index)
      check(
        hex(input.script) === buyerScript && input.value > postage,
        'Every BTC funding input must belong to the buyer and exceed the reserved 1,000-sat carrier size.',
      );
    total += input.value;
  }
  check(total <= maxMoney, 'Bitcoin input value exceeds the monetary limit.');
  const left = remaining - quantity;
  const outputs = [
    { script: bytes(buyerScript), value: postage },
    { script: bytes(inventory.ownerScript), value: sellerSats },
  ];
  const changeVout = left > 0n ? outputs.length : null;
  if (left > 0n) outputs.push({ script: bytes(inventory.ownerScript), value: postage });
  const change = total - outputs.reduce((s, out) => s + out.value, 0n) - fee;
  check(
    change === 0n || (change >= paymentDust && change !== postage),
    'BTC change must be zero or at least 546 sats and cannot use the 1,000-sat carrier size. Adjust funding or the explicit fee.',
  );
  const btcChangeVout = change > 0n ? outputs.length : null;
  if (change > 0n) outputs.push({ script: bytes(buyerScript), value: change });
  const fill = {
    kind: 'satfold/allocation-fill/1',
    bitcoinGenesis: inventory.bitcoinGenesis,
    mint: inventory.mint,
    previousInventory: inventory.outpoint,
    previousUnits: String(remaining),
    sellerScript: inventory.ownerScript,
    buyerScript,
    units,
    remainingUnits: String(left),
    rateNumerator,
    rateDenominator,
    quoteSlot,
    quoteHeight,
    expiryHeight,
    maxPaymentSats,
    sellerSats: String(sellerSats),
    feeSats,
    buyerChangeSats: String(change),
    buyerVout: 0,
    sellerVout: 1,
    inventoryVout: changeVout,
    btcChangeVout,
    commitmentVout: outputs.length,
  };
  outputs.push({ script: bytes(allocationCommitment(fill)), value: 0n });
  return { fill, inputs, outputs };
}
function psbtFor({ inputs, outputs }) {
  const psbt = new Psbt();
  psbt.setVersion(2);
  for (const prev of inputs)
    psbt.addInput({
      hash: prev.txid,
      index: prev.index,
      sequence: 0xfffffffd,
      witnessUtxo: { script: prev.script, value: prev.value },
    });
  for (const out of outputs) psbt.addOutput(out);
  return psbt;
}
export function prepareAllocationFill(args) {
  const plan = fillPlan(args);
  return {
    fill: plan.fill,
    psbtBase64: psbtFor(plan).toBase64(),
    sellerSats: plan.fill.sellerSats,
    buyerChangeSats: plan.fill.buyerChangeSats,
  };
}
function replay({ inventory, funding, fill }) {
  const plan = fillPlan({ ...fill, inventory, funding });
  check(
    canonical(plan.fill) === canonical(fill),
    'Allocation receipt differs from the independently calculated terms or output map.',
  );
  return plan;
}
export function validateAllocationPsbt({ inventory, funding, fill, psbtBase64, currentHeight }) {
  check(
    number(currentHeight) && currentHeight >= fill.quoteHeight && currentHeight <= fill.expiryHeight,
    'Bitcoin reference quote expired or predates its observed height.',
  );
  check(
    typeof psbtBase64 === 'string' && psbtBase64.length <= 400000,
    'Invalid or oversized allocation PSBT.',
  );
  const plan = replay({ inventory, funding, fill }),
    expected = psbtFor(plan),
    psbt = Psbt.fromBase64(psbtBase64);
  const unsigned = Transaction.fromBuffer(expected.data.globalMap.unsignedTx.toBuffer());
  check(
    hex(psbt.data.globalMap.unsignedTx.toBuffer()) === hex(expected.data.globalMap.unsignedTx.toBuffer()),
    'PSBT inputs or outputs differ from the agreed fill.',
  );
  for (const [i, data] of psbt.data.inputs.entries()) {
    const prev = plan.inputs[i];
    check(
      data.witnessUtxo?.value === prev.value &&
        hex(data.witnessUtxo.script) === hex(prev.script) &&
        (!data.nonWitnessUtxo || hex(data.nonWitnessUtxo) === prev.raw) &&
        (data.sighashType === undefined ||
          data.sighashType === Transaction.SIGHASH_ALL ||
          (prev.script[0] === 0x51 && data.sighashType === 0)) &&
        !data.redeemScript &&
        !data.witnessScript &&
        !data.tapLeafScript &&
        !data.tapScriptSig &&
        !data.tapMerkleRoot,
      'PSBT signer data differs from the confirmed previous outputs or supported signature policy.',
    );
    check(!data.finalScriptSig?.length, 'Unexpected legacy scriptSig.');
    if (data.partialSig) {
      check(prev.script[0] === 0 && data.partialSig.length === 1, 'Unexpected Bitcoin partial signature.');
      verifyWitnessAt(unsigned, plan.inputs, i, [data.partialSig[0].signature, data.partialSig[0].pubkey]);
    }
    if (data.tapKeySig) {
      check(prev.script[0] === 0x51, 'Unexpected Taproot signature.');
      verifyWitnessAt(unsigned, plan.inputs, i, [data.tapKeySig]);
    }
    if (data.finalScriptWitness) {
      const raw = data.finalScriptWitness,
        w = [],
        count = raw[0];
      check(count === 1 || count === 2, 'Invalid finalized witness count.');
      let offset = 1;
      for (let j = 0; j < count; j++) {
        const len = raw[offset++];
        check(len > 0 && len < 253 && offset + len <= raw.length, 'Unexpected finalized witness length.');
        w.push(raw.slice(offset, offset + len));
        offset += len;
      }
      check(offset === raw.length, 'Unexpected finalized witness bytes.');
      verifyWitnessAt(unsigned, plan.inputs, i, w);
    }
  }
  return true;
}
function verifyWitnessAt(tx, inputs, index, w) {
  const prev = inputs[index],
    input = tx.ins[index];
  check(input.script.length === 0, 'Expected native SegWit input.');
  if (prev.script[0] === 0) {
    check(
      w.length === 2 && w[1].length === 33 && hex(crypto.hash160(w[1])) === hex(prev.script.slice(2)),
      'Buyer or seller witness does not own the input.',
    );
    const { signature, hashType } = script.signature.decode(w[0]);
    const code = payments.p2pkh({ pubkey: w[1] }).output;
    check(
      hashType === Transaction.SIGHASH_ALL &&
        ecc.verify(tx.hashForWitnessV0(index, code, prev.value, hashType), w[1], signature, true),
      'Invalid SIGHASH_ALL allocation signature.',
    );
  } else {
    check(
      w.length === 1 && (w[0].length === 64 || (w[0].length === 65 && w[0][64] === Transaction.SIGHASH_ALL)),
      'Expected a key-path Taproot signature committing to all inputs and outputs.',
    );
    const hashType = w[0].length === 64 ? 0 : w[0][64];
    const digest = tx.hashForWitnessV1(
      index,
      inputs.map((v) => v.script),
      inputs.map((v) => v.value),
      hashType,
    );
    check(
      ecc.verifySchnorr(digest, prev.script.slice(2), w[0].slice(0, 64)),
      'Invalid Taproot allocation signature.',
    );
  }
}
export function verifyAllocationFill({ inventory, fill, rawTransaction, funding, settlementHeight }) {
  check(
    number(settlementHeight) && settlementHeight >= fill.quoteHeight,
    'Settlement predates the price reference.',
  );
  const plan = replay({ inventory, funding, fill }),
    tx = wire(rawTransaction);
  check(
    tx.version === 2 &&
      tx.locktime === 0 &&
      tx.ins.length === plan.inputs.length &&
      tx.outs.length === plan.outputs.length &&
      tx.ins.every((input, i) => inputId(input) === plan.inputs[i].ref && input.sequence === 0xfffffffd) &&
      tx.outs.every(
        (out, i) => out.value === plan.outputs[i].value && hex(out.script) === hex(plan.outputs[i].script),
      ),
    'Bitcoin inputs, seller payment, delivery, change, fee or OP_RETURN differ from the fill.',
  );
  tx.ins.forEach((input, i) => verifyWitnessAt(tx, plan.inputs, i, input.witness));
  const txid = tx.getId(),
    delivery = {
      outpoint: txid + ':0',
      ownerScript: fill.buyerScript,
      units: fill.units,
      postageSats: String(postage),
    };
  const consumed = [...inventory.protectedOutpoints, ...plan.inputs.map((i) => i.ref)];
  const changeOutpoint = fill.inventoryVout === null ? null : txid + ':' + fill.inventoryVout;
  const nextInventory =
    changeOutpoint === null
      ? null
      : {
          ...inventory,
          outpoint: changeOutpoint,
          units: fill.remainingUnits,
          rawTransaction,
          depth: inventory.depth + 1,
          protectedOutpoints: [...consumed, delivery.outpoint],
        };
  const deliveryInventory = {
    ...inventory,
    ...delivery,
    rawTransaction,
    depth: inventory.depth + 1,
    protectedOutpoints: changeOutpoint ? [...consumed, changeOutpoint] : consumed,
  };
  return {
    txid,
    delivery,
    deliveryInventory,
    nextInventory,
    late: settlementHeight > fill.expiryHeight,
    sellerSats: fill.sellerSats,
    feeSats: fill.feeSats,
    remainingUnits: fill.remainingUnits,
    settlementHeight,
  };
}

// Only the regtest fixture accepts caller-supplied headers. Production callers must anchor
// every included transaction and check current unspent outputs against the active mainnet.
const blockProof = (entry, headers) => {
  check(
    number(entry.blockHeight) && entry.blockHeight > 0 && entry.blockHeight + 6 <= headers.length,
    'Bitcoin transaction lacks six confirmations.',
  );
  check(
    typeof entry.rawBlock === 'string' && entry.rawBlock.length <= 8000000,
    'Invalid regtest block bytes.',
  );
  const block = Block.fromHex(entry.rawBlock),
    tx = wire(entry.rawTransaction);
  check(
    block.getId() === headers[entry.blockHeight].getId() &&
      block.checkTxRoots() &&
      block.transactions?.some((row) => row.toHex() === tx.toHex()),
    'Block header, Merkle root, witness or transaction inclusion differs.',
  );
  return tx.getId();
};
export async function verifyAllocationVector(vector) {
  check(
    vector?.scope === ALLOCATION_VECTOR_SCOPE &&
      vector.genesis?.scope === 'bitcoin-regtest / signed Solana fixture, offline',
    'Expected an isolated Bitcoin regtest allocation proof.',
  );
  const [{ verifyGenesisVector }, { decodeLaunchInscription }] = await Promise.all([
    import('./launch-vector.mjs'),
    import('./profile.mjs'),
  ]);
  const authorization = verifyGenesisVector(vector.genesis);
  const { manifest } = decodeLaunchInscription(Buffer.from(vector.genesis.inscription));
  const headers = vector.genesis.bitcoin.headers.map((h) => Block.fromHex(h));
  check(headers[0].getId() === regtestGenesis, 'Expected the regtest genesis block.');
  const bindingTxid = blockProof(vector.binding, headers);
  check(
    headers[vector.binding.blockHeight + 5].getId() === manifest.bitcoinInventoryCheckpoint &&
      vector.genesis.bitcoin.blockHeight > vector.binding.blockHeight + 5,
    'The issuance must commit to six previous binding confirmations.',
  );
  const first = verifyInventoryBinding({ manifest, rawTransaction: vector.binding.rawTransaction });
  const live = new Map([[first.outpoint, first]]),
    consumed = new Set(),
    owners = new Map([[first.outpoint, null]]);
  check(
    Array.isArray(vector.fills) && vector.fills.length > 0 && vector.fills.length <= 128,
    'Invalid number of regtest fills.',
  );
  const receipts = [];
  let lastHeight = vector.genesis.bitcoin.blockHeight;
  for (const item of vector.fills) {
    blockProof(item, headers);
    check(item.blockHeight > lastHeight, 'Regtest fills must appear in increasing block order.');
    lastHeight = item.blockHeight;
    const inventory = live.get(item.fill.previousInventory);
    check(inventory, 'Fill spends unknown or consumed native inventory.');
    for (const source of item.funding) {
      const ref = previous(source.rawTransaction, source.vout).ref;
      check(!live.has(ref) && !consumed.has(ref), 'Funding reuses an allocated or previously spent output.');
      consumed.add(ref);
    }
    const result = verifyAllocationFill({
      inventory,
      fill: item.fill,
      rawTransaction: item.rawTransaction,
      funding: item.funding,
      settlementHeight: item.blockHeight,
    });
    live.delete(inventory.outpoint);
    consumed.add(inventory.outpoint);
    owners.set(inventory.outpoint, result.txid);
    owners.set(result.delivery.outpoint, null);
    if (result.nextInventory) owners.set(result.nextInventory.outpoint, null);
    live.set(result.delivery.outpoint, result.deliveryInventory);
    if (result.nextInventory) live.set(result.nextInventory.outpoint, result.nextInventory);
    receipts.push({
      txid: result.txid,
      delivery: result.delivery,
      remainingUnits: result.remainingUnits,
      sellerSats: result.sellerSats,
      feeSats: result.feeSats,
      late: result.late,
      blockHeight: item.blockHeight,
      confirmations: headers.length - item.blockHeight,
      quoteSlot: item.fill.quoteSlot,
      rateNumerator: item.fill.rateNumerator,
      rateDenominator: item.fill.rateDenominator,
    });
  }
  // An inclusion proof alone cannot prove an output is unspent. Read every block from the
  // binding through this regtest tip and reject any undeclared spend of a tracked token.
  check(
    Array.isArray(vector.activityBlocks) &&
      vector.activityBlocks.length === headers.length - vector.binding.blockHeight,
    'Incomplete Bitcoin spend history.',
  );
  const observed = new Set();
  for (const [offset, raw] of vector.activityBlocks.entries()) {
    check(typeof raw === 'string' && raw.length <= 8000000, 'Invalid Bitcoin history block.');
    const block = Block.fromHex(raw);
    check(
      block.getId() === headers[vector.binding.blockHeight + offset].getId() && block.checkTxRoots(),
      'Bitcoin spend history differs from the anchored blockchain.',
    );
    for (const tx of block.transactions)
      for (const input of tx.ins) {
        const ref = inputId(input);
        if (!owners.has(ref)) continue;
        check(
          !observed.has(ref) && owners.get(ref) === tx.getId(),
          'An allocated output has a conflicting or undeclared spend.',
        );
        observed.add(ref);
      }
  }
  for (const [ref, spender] of owners)
    check(!spender || observed.has(ref), 'Missing declared native settlement.');
  const balances = [...live.values()].map(({ outpoint, ownerScript, units, postageSats }) => ({
    outpoint,
    ownerScript,
    units,
    postageSats,
  }));
  const total = balances.reduce((sum, b) => sum + BigInt(b.units), 0n);
  check(total === BigInt(MAINNET_SUPPLY.bitcoinAllocation), 'Allocation supply failed conservation.');
  return {
    scope: vector.scope,
    bitcoinNetwork: 'regtest',
    solanaNetwork: 'signed offline fixture',
    mint: manifest.mint,
    pool: manifest.pool,
    bindingTxid,
    genesisInscriptionId: vector.genesis.bitcoin.inscriptionId,
    ownerFingerprint: authorization.ownerFingerprint,
    receipts,
    balances,
    totalUnits: String(total),
    decimals: MAINNET_SUPPLY.decimals,
  };
}
