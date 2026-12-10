// Peer-to-peer allocation sales. The registry exchanges preimages and signatures;
// active-chain Bitcoin data and the independently quoted Solana pool decide their meaning.
import { Buffer } from 'buffer';
import { Psbt, Transaction, address, networks, script } from 'bitcoinjs-lib';
import * as ecc from '@bitcoinerlab/secp256k1';
import { getBitcoinTransaction, getBitcoinTip, getBitcoinFeeEstimates } from './bitcoin.mjs';
import {
  prepareAllocationFill,
  validateAllocationPsbt,
  verifyAllocationFill,
  verifyInventoryBinding,
} from './bitcoin-allocation.mjs';
const orderPath = '/api/mainnet/bitcoin-orders';
const services = ['https://mempool.space/api', 'https://blockstream.info/api'];
const outpoint = /^([a-f0-9]{64}):(0|[1-9]\d{0,5})$/;
const bcGenesis = '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f';
const check = (v, m) => {
  if (!v) throw Error(m);
};
const hex = (v) => Buffer.from(v).toString('hex');
const inputScript = (a) => hex(address.toOutputScript(a, networks.bitcoin));
const timeout = (signal) =>
  signal ? AbortSignal.any([signal, AbortSignal.timeout(16000)]) : AbortSignal.timeout(16000);
async function json(url, options = {}) {
  const res = await fetch(url, { ...options, cache: 'no-store', signal: timeout(options.signal) });
  const result = await res.json();
  if (!res.ok) throw Error(result.error || 'Bitcoin order source unavailable.');
  return result;
}
export const listOrders = (mint, signal) => json(orderPath + '?mint=' + encodeURIComponent(mint), { signal });
export const saveOrder = (order, signed) =>
  json(orderPath, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // Each verifier replays the active ancestry before signing. The exchange only needs
    // the current output and spend preimages, irrespective of the number of earlier fills.
    body: JSON.stringify({
      order: { ...order, inventory: { ...order.inventory, protectedOutpoints: [] } },
      signed,
    }),
  });
async function readSpend(ref, signal) {
  const match = outpoint.exec(ref);
  check(match, 'Invalid Bitcoin output.');
  const path = '/tx/' + match[1] + '/outspend/' + match[2];
  const [a, b] = await Promise.all(services.map((base) => json(base + path, { signal })));
  check(
    typeof a.spent === 'boolean' && a.spent === b.spent && (!a.spent || a.txid === b.txid),
    'Bitcoin providers disagree about this output. Refresh after they synchronize.',
  );
  return a;
}
async function confirmedTx(txid, signal, depth = 6, verifyWitness = false) {
  const tx = await getBitcoinTransaction(txid, { includeRaw: true, verifyWitness, signal });
  check(
    tx.crossChecked && tx.merkleVerified && tx.confirmations >= depth,
    'Waiting for the required Bitcoin confirmations.',
  );
  return tx;
}
async function traceInventory(entry, signal, target) {
  check(
    entry.protocol === 'satfold/dbc-3' && entry.inventory && entry.bitcoinInventory,
    'This launch has no native Bitcoin inventory.',
  );
  const seed = await confirmedTx(entry.bitcoinInventory.split(':')[0], signal);
  let inventory = verifyInventoryBinding({
    manifest: { ...entry, bitcoinGenesis: bcGenesis },
    rawTransaction: seed.rawHex,
  });
  // A record without a matching on-chain spend cannot change ownership. An unknown
  // spend or reorganization halts trading until the corresponding evidence is available.
  while (inventory) {
    signal?.throwIfAborted();
    if (target === inventory.outpoint) return inventory;
    const spend = await readSpend(inventory.outpoint, signal);
    if (!spend.spent) {
      check(!target, 'This order does not descend from the verified launch inventory.');
      return inventory;
    }
    const [actual, order] = await Promise.all([
      confirmedTx(spend.txid, signal, 6, true),
      json(orderPath + '?txid=' + spend.txid, { signal }),
    ]);
    check(order.mint === entry.mint, 'Continuation record belongs to another mint.');
    inventory = verifyAllocationFill({
      inventory,
      fill: order.fill,
      funding: order.funding,
      rawTransaction: actual.rawHex,
      settlementHeight: actual.height,
    }).nextInventory;
  }
  throw Error('The opening Bitcoin inventory has sold out.');
}
export const activeInventory = (entry, signal) => traceInventory(entry, signal, null);
export async function checkBitcoinDelivery(entry, order, txid, signal) {
  check(order.mint === entry.mint && order.inscriptionId === entry.id, 'Order belongs to another launch.');
  const [inventory, actual] = await Promise.all([
    traceInventory(entry, signal, order.fill.previousInventory),
    confirmedTx(txid, signal, 6, true),
  ]);
  const sale = verifyAllocationFill({
    inventory,
    fill: order.fill,
    funding: order.funding,
    rawTransaction: actual.rawHex,
    settlementHeight: actual.height,
  });
  const spend = await readSpend(sale.delivery.outpoint, signal);
  return { ...sale, height: actual.height, confirmations: actual.confirmations, spent: spend.spent };
}
export function checkReference(entry, quote) {
  check(
    quote.pool === entry.pool &&
      quote.baseMint === entry.mint &&
      quote.config === entry.config &&
      quote.configHash === entry.configHash &&
      quote.quoteMint === entry.quoteMint &&
      quote.baseDecimals === entry.decimals &&
      quote.quoteDecimals === 8 &&
      Number.isSafeInteger(quote.slot) &&
      /^[1-9]\d*$/.test(quote.amountOut) &&
      /^[1-9]\d*$/.test(quote.amountIn),
    'The reference quote differs from this launch.',
  );
}
async function price(entry, amount, signal) {
  const { tradeVenue } = await import('./trade-venue.mjs');
  const venue = await tradeVenue(entry, false, signal);
  const q = await venue.quote(amount);
  check(q.marketPool === venue.pool, 'Meteora returned a different active trading venue.');
  checkReference(entry, q);
  return q;
}
export async function readBitcoinOffer(entry, btc, signal) {
  const { parseWbtc } = await import('./meteora.mjs');
  const sats = parseWbtc(btc).toString();
  check(BigInt(sats) >= 546n, 'Enter at least 546 satoshis (0.00000546 BTC).');
  const [inventory, reference, tip, fees] = await Promise.all([
    activeInventory(entry, signal),
    price(entry, sats, signal),
    getBitcoinTip({ signal }),
    getBitcoinFeeEstimates({ signal }),
  ]);
  check(
    BigInt(reference.amountOut) <= BigInt(inventory.units),
    'The Bitcoin inventory cannot fill this amount.',
  );
  // Conservative 2-input/5-output estimate. The exact fixed fee is shown before signing.
  const rate = Number(
    fees.estimates.find((v) => v.target === 3)?.rate || fees.estimates.find((v) => v.target === 6)?.rate,
  );
  check(Number.isFinite(rate) && rate > 0 && rate <= 5000, 'A reliable Bitcoin fee estimate is unavailable.');
  return {
    inventory,
    reference,
    quoteHeight: tip.height,
    expiryHeight: tip.height + 2,
    feeSats: String(Math.ceil(rate * 360)),
    readAt: Date.now(),
  };
}
export async function fundingOptions(walletAddress, signal) {
  // Candidates are displayed for manual selection. Esplora cannot classify inscriptions or other assets.
  const rows = await json(services[0] + '/address/' + encodeURIComponent(walletAddress) + '/utxo', {
    signal,
  });
  return rows
    .filter(
      (x) =>
        x.status?.confirmed &&
        x.value > 1000 &&
        /^[a-f0-9]{64}$/.test(x.txid) &&
        Number.isSafeInteger(x.vout) &&
        Number.isSafeInteger(x.value),
    )
    .sort((a, b) => a.value - b.value)
    .map((x) => ({ outpoint: x.txid + ':' + x.vout, value: x.value }));
}
export async function buildBitcoinOrder(entry, offer, walletAddress, fundingRef, signal) {
  check(
    Date.now() >= offer.readAt && Date.now() - offer.readAt < 90000,
    'Refresh the Meteora price before building this trade.',
  );
  const m = outpoint.exec(fundingRef);
  check(m, 'Choose an unspent ordinary BTC output.');
  const [fundingTx, spend, tip] = await Promise.all([
    confirmedTx(m[1], signal, 1),
    readSpend(fundingRef, signal),
    getBitcoinTip({ signal }),
  ]);
  check(!spend.spent && tip.height <= offer.expiryHeight, 'Funding was spent or the offer has expired.');
  const funding = [{ rawTransaction: fundingTx.rawHex, vout: Number(m[2]) }];
  const actual = Transaction.fromHex(fundingTx.rawHex).outs[Number(m[2])];
  const buyerScript = inputScript(walletAddress);
  check(
    actual?.value > 1000n &&
      hex(actual.script) === buyerScript &&
      buyerScript !== offer.inventory.ownerScript,
    'Select a plain BTC funding output owned by a different buyer wallet.',
  );
  const ref = offer.reference;
  const { fill, psbtBase64 } = prepareAllocationFill({
    inventory: offer.inventory,
    funding,
    buyerScript,
    units: ref.amountOut,
    rateNumerator: ref.amountIn,
    rateDenominator: ref.amountOut,
    quoteSlot: ref.slot,
    quoteHeight: offer.quoteHeight,
    expiryHeight: offer.expiryHeight,
    maxPaymentSats: ref.amountIn,
    feeSats: offer.feeSats,
  });
  return {
    format: 'satfold/bitcoin-order/1',
    inscriptionId: entry.id,
    mint: entry.mint,
    inventory: offer.inventory,
    fill,
    funding,
    psbtBase64,
  };
}
export function assertBuyerSignature(order) {
  validateAllocationPsbt({ ...order, currentHeight: order.fill.quoteHeight });
  const p = Psbt.fromBase64(order.psbtBase64);
  check(
    p.inputCount === 2 &&
      !p.data.inputs[0].finalScriptWitness &&
      !p.data.inputs[0].partialSig &&
      !p.data.inputs[0].tapKeySig,
    'Expected a buyer-only order.',
  );
  const data = p.data.inputs[1],
    tap = order.fill.buyerScript.startsWith('5120');
  const sig = tap ? data.tapKeySig : data.partialSig?.[0]?.signature;
  check(
    sig &&
      (tap
        ? sig.length === 64 || (sig.length === 65 && sig[64] === 1)
        : script.signature.decode(sig).hashType === 1),
    'A buyer signature covering every input and output is required.',
  );
  check(
    p.validateSignaturesOfInput(1, (key, hash, sig) =>
      tap ? ecc.verifySchnorr(hash, key, sig) : ecc.verify(hash, key, sig, true),
    ),
    'Invalid buyer signature.',
  );
}
export const validateBuyerOrderSignature = assertBuyerSignature;
export async function freshOrder(entry, order, role, signal) {
  check(entry.id === order.inscriptionId && entry.mint === order.mint, 'Order belongs to another launch.');
  const [inventory, tip, market] = await Promise.all([
    activeInventory(entry, signal),
    getBitcoinTip({ signal }),
    price(entry, order.fill.sellerSats, signal),
  ]);
  validateAllocationPsbt({ ...order, inventory, currentHeight: tip.height });
  const fundingRef =
    Transaction.fromHex(order.funding[0].rawTransaction).getId() + ':' + order.funding[0].vout;
  check(!(await readSpend(fundingRef, signal)).spent, 'The buyer funding output has already been spent.');
  check(
    order.fill.expiryHeight === order.fill.quoteHeight + 2 && order.fill.quoteSlot >= entry.solanaSlot,
    'The Bitcoin order has an invalid reference window.',
  );
  const qty = BigInt(order.fill.units),
    current = BigInt(market.amountOut);
  // A quote more than 0.5% away from the current Meteora output must be refreshed, in either direction.
  check(
    (qty >= current ? qty - current : current - qty) * 10000n <= current * 50n &&
      order.fill.quoteSlot <= market.slot,
    'Meteora pricing moved. Request a new native Bitcoin order.',
  );
  check(
    order.fill.maxPaymentSats === order.fill.sellerSats &&
      order.fill.rateNumerator === order.fill.sellerSats &&
      order.fill.rateDenominator === order.fill.units,
    'Settlement rate differs from the reviewed Bitcoin payment.',
  );
  if (role === 'seller') assertBuyerSignature({ ...order, inventory });
  return { inventory, height: tip.height };
}
export async function walletSignOrder(wallet, entry, order, role, signal) {
  const { inventory, height } = await freshOrder(entry, order, role, signal);
  const signerScript = inputScript(wallet.address);
  check(
    signerScript === (role === 'seller' ? inventory.ownerScript : order.fill.buyerScript),
    'Connect the wallet that controls this side of the order.',
  );
  check(
    wallet.signPsbt,
    'This wallet does not expose partial PSBT signing. Use the reviewed PSBT in a compatible Bitcoin signer and import it.',
  );
  const result = await wallet.signPsbt(order.psbtBase64, [role === 'seller' ? 0 : 1]);
  return acceptOrderSignature(order, result, role, inventory, height);
}
export function acceptOrderSignature(order, signedPsbt, role, inventory, height) {
  validateAllocationPsbt({ ...order, inventory, psbtBase64: signedPsbt, currentHeight: height });
  const base = Psbt.fromBase64(order.psbtBase64),
    signed = Psbt.fromBase64(signedPsbt);
  // Only carry the intended signatures; never publish wallet derivation or global XPUB data.
  const i = role === 'buyer' ? 1 : 0;
  let { partialSig, tapKeySig, finalScriptWitness } = signed.data.inputs[i];
  // Some wallets finalize their input even with broadcast disabled. P2WPKH and
  // key-path P2TR witnesses only contain short pushes. Recover the signature so
  // the coordinator can validate it before accepting a buyer offer.
  if (role === 'buyer' && finalScriptWitness && !partialSig && !tapKeySig) {
    const w = finalScriptWitness;
    if (w[0] === 1 && (w[1] === 64 || w[1] === 65) && w.length === w[1] + 2) {
      tapKeySig = w.slice(2);
    } else if (w[0] === 2 && w[1] <= 73 && w[2 + w[1]] === 33 && w.length === 36 + w[1]) {
      partialSig = [{ signature: w.slice(2, 2 + w[1]), pubkey: w.slice(3 + w[1]) }];
    } else throw Error('Unsupported finalized Bitcoin witness.');
    finalScriptWitness = undefined;
  }
  check(
    partialSig || tapKeySig || (role === 'seller' && finalScriptWitness),
    'Wallet supplied no supported signature for this input.',
  );
  base.updateInput(i, {
    ...(partialSig && { partialSig }),
    ...(tapKeySig && { tapKeySig }),
    ...(finalScriptWitness && { finalScriptWitness }),
  });
  if (role === 'buyer') {
    const result = { ...order, inventory, psbtBase64: base.toBase64() };
    assertBuyerSignature(result);
    return { order: result };
  }
  for (let ix = 0; ix < base.inputCount; ix++)
    if (!base.data.inputs[ix].finalScriptWitness) base.finalizeInput(ix);
  const raw = base.extractTransaction().toHex();
  const delivery = verifyAllocationFill({
    inventory,
    fill: order.fill,
    funding: order.funding,
    rawTransaction: raw,
    settlementHeight: height,
  });
  return { order, raw, delivery };
}
export async function broadcastOrder(entry, order, raw, signal) {
  const { inventory, height } = await freshOrder(entry, order, 'seller', signal);
  const expected = verifyAllocationFill({
    inventory,
    fill: order.fill,
    funding: order.funding,
    rawTransaction: raw,
    settlementHeight: height,
  });
  // Save preimages and the immutable signed bytes before a network timeout can obscure the result.
  await saveOrder(order);
  await saveOrder(order, raw);
  const res = await fetch(services[0] + '/tx', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: raw,
    signal: timeout(signal),
  });
  check(
    res.ok && (await res.text()).trim() === expected.txid,
    'Broadcast status uncertain. Check the displayed transaction ID before submitting the identical signed order again.',
  );
  return expected.txid;
}
