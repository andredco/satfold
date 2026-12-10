import { address, networks } from 'bitcoinjs-lib';
import { PublicKey } from '@solana/web3.js';
import bs58 from 'bs58';
import { verifyQuoteSignature } from '@defuse-protocol/one-click-sdk-typescript';
import { mainnetConnection, MAINNET } from './meteora.mjs';

const base = 'https://1click.chaindefuser.com/v0',
  btc = '1cs_v1:btc:native:coin',
  sol = 'nep141:sol.omft.near';
const positive = (v) => typeof v === 'string' && /^[1-9]\d{0,18}$/.test(v);
const assert = (ok, msg) => {
  if (!ok) throw Error(msg);
};
const liveSignal = (signal) =>
  signal ? AbortSignal.any([signal, AbortSignal.timeout(18000)]) : AbortSignal.timeout(18000);
function checkAddress(addr) {
  try {
    address.toOutputScript(addr, networks.bitcoin);
  } catch {
    throw Error('A mainnet Bitcoin address is required.');
  }
}
export function validateBitcoinQuote(data, request, now = Date.now(), allowExpired = false) {
  const q = data.quote,
    r = data.quoteRequest;
  assert(
    q && r && Object.entries(request).every(([k, v]) => r[k] === v),
    'Provider quote differs from the requested amount, wallets or networks.',
  );
  assert(
    r.depositType === 'ORIGIN_CHAIN' &&
      r.recipientType === 'DESTINATION_CHAIN' &&
      r.refundType === 'ORIGIN_CHAIN' &&
      r.originAsset === btc &&
      r.destinationAsset === sol &&
      r.swapType === 'EXACT_INPUT' &&
      r.slippageTolerance === 50 &&
      !r.appFees?.length,
    'Unsupported funding terms.',
  );
  assert(
    positive(q.amountIn) &&
      q.amountIn === r.amount &&
      positive(q.amountOut) &&
      positive(q.minAmountOut) &&
      BigInt(q.minAmountOut) <= BigInt(q.amountOut) &&
      BigInt(q.minAmountOut) >= (BigInt(q.amountOut) * 9950n) / 10000n,
    'Invalid funding amounts.',
  );
  checkAddress(r.refundTo);
  new PublicKey(r.recipient);
  const deadline = Math.min(
    Date.parse(r.deadline),
    q.deadline ? Date.parse(q.deadline) : Infinity,
    q.timeWhenInactive ? Date.parse(q.timeWhenInactive) : Infinity,
  );
  assert(Number.isFinite(deadline) && (allowExpired || deadline > now), 'Bitcoin funding quote expired.');
  const authenticated = verifyQuoteSignature(data);
  assert(authenticated, 'The provider signature could not be authenticated. Request a fresh quote.');
  if (!r.dry) {
    assert(
      !q.depositMemo && (!r.depositMode || r.depositMode === 'SIMPLE'),
      'Unsupported Bitcoin deposit instructions.',
    );
    checkAddress(q.depositAddress);
    assert(
      typeof data.correlationId === 'string' && data.correlationId.length > 0,
      'Missing Bitcoin route identifier.',
    );
  }
  return {
    provider: 'NEAR Intents 1Click',
    request,
    authenticated,
    depositAddress: r.dry ? null : q.depositAddress,
    quoteId: data.correlationId,
    providerSignature: data.signature,
    signedQuote: {
      quote: q,
      quoteRequest: r,
      signature: data.signature,
      timestamp: data.timestamp,
      correlationId: data.correlationId,
    },
    deadline,
    amountRaw: r.amount,
    receivedRaw: q.amountOut,
    minimumRaw: q.minAmountOut,
    recipient: r.recipient,
    refundAddress: r.refundTo,
    refundFee: q.refundFee,
    withdrawFee: q.withdrawFee,
    timeEstimate: q.timeEstimate,
  };
}
export async function quoteBitcoinFunding(
  { amountRaw, refundAddress, recipient, signal, dryRun = true },
  request = fetch,
) {
  assert(positive(amountRaw) && BigInt(amountRaw) <= 2100000000000000n, 'Enter a positive Bitcoin amount.');
  checkAddress(refundAddress);
  assert(PublicKey.isOnCurve(new PublicKey(recipient).toBytes()), 'Use your receiving Solana wallet.');
  const body = {
    dry: dryRun,
    swapType: 'EXACT_INPUT',
    slippageTolerance: 50,
    originAsset: btc,
    depositType: 'ORIGIN_CHAIN',
    destinationAsset: sol,
    amount: amountRaw,
    refundTo: refundAddress,
    refundType: 'ORIGIN_CHAIN',
    recipient,
    recipientType: 'DESTINATION_CHAIN',
    deadline: new Date(Date.now() + 60 * 60_000).toISOString(),
  };
  const res = await request(base + '/quote', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: liveSignal(signal),
  });
  const data = await res.json();
  assert(
    res.ok,
    typeof data.message === 'string'
      ? data.message.slice(0, 220)
      : 'No Bitcoin funding route for this amount.',
  );
  return validateBitcoinQuote(data, body);
}
function sameFundingRequest(qr, receipt) {
  assert(
    qr.amountRaw === receipt.amountRaw &&
      qr.deadline === receipt.deadline &&
      qr.depositAddress === receipt.depositAddress &&
      qr.providerSignature === receipt.providerSignature &&
      qr.minimumRaw === receipt.minimumRaw &&
      qr.recipient === receipt.recipient &&
      qr.refundAddress === receipt.refundAddress,
    'Provider evidence differs from the saved Bitcoin funding request.',
  );
}
export async function bitcoinFundingStatus(receipt, signal, request = fetch) {
  checkAddress(receipt.depositAddress);
  const res = await request(
    base + '/status?' + new URLSearchParams({ depositAddress: receipt.depositAddress }),
    { cache: 'no-store', signal: liveSignal(signal) },
  );
  assert(
    res.ok,
    'Provider status is temporarily unavailable. Your saved funding request is still on this device.',
  );
  const data = await res.json(),
    qr = validateBitcoinQuote(
      { ...data.quoteResponse, correlationId: data.correlationId },
      receipt.request,
      Date.now(),
      true,
    );
  sameFundingRequest(qr, receipt);
  assert(
    [
      'PENDING_DEPOSIT',
      'KNOWN_DEPOSIT_TX',
      'PROCESSING',
      'SUCCESS',
      'INCOMPLETE_DEPOSIT',
      'REFUNDED',
      'FAILED',
    ].includes(data.status),
    'Unrecognized Bitcoin funding status.',
  );
  const status = {
    state: data.status,
    safeToPay: data.status === 'PENDING_DEPOSIT' && Date.now() < qr.deadline,
    receivedRaw: null,
    refundRaw:
      data.status === 'REFUNDED' && positive(data.swapDetails?.refundedAmount)
        ? data.swapDetails.refundedAmount
        : null,
    refundReason:
      typeof data.swapDetails?.refundReason === 'string' ? data.swapDetails.refundReason.slice(0, 180) : null,
    sourceTx: (data.swapDetails?.originChainTxHashes || [])
      .map((x) => x.hash)
      .find((x) => /^[\da-f]{64}$/i.test(x)),
  };
  if (data.status !== 'SUCCESS') return status;
  const hashes = (data.swapDetails?.destinationChainTxHashes || [])
    .map((x) => x.hash)
    .filter(
      (x) => typeof x === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(x) && bs58.decode(x).length === 64,
    );
  const conn = await mainnetConnection(MAINNET.rpc, signal);
  let received = 0n;
  const verified = [];
  for (const hash of [...new Set(hashes)].slice(0, 8)) {
    const tx = await conn.getTransaction(hash, {
      commitment: 'finalized',
      maxSupportedTransactionVersion: 0,
    });
    if (!tx?.meta || tx.meta.err) continue;
    const m = tx.meta,
      keys = tx.transaction.message.getAccountKeys({
        accountKeysFromLookups: m.loadedAddresses || { writable: [], readonly: [] },
      });
    const index = Array.from({ length: keys.length }, (_, i) => keys.get(i).toBase58()).indexOf(
      receipt.recipient,
    );
    if (
      index < 0 ||
      !Number.isSafeInteger(m.postBalances[index]) ||
      !Number.isSafeInteger(m.preBalances[index])
    )
      continue;
    const delta = BigInt(m.postBalances[index]) - BigInt(m.preBalances[index]);
    if (delta <= 0n) continue;
    verified.push(hash);
    received += delta;
  }
  if (received >= BigInt(receipt.minimumRaw)) {
    status.receivedRaw = String(received);
    status.destinationTx = verified;
  }
  return status;
}

export async function bitcoinFundingPaymentProof(receipt, txid, signal) {
  const { getBitcoinTransaction } = await import('./bitcoin.mjs');
  sameFundingRequest(validateBitcoinQuote(receipt.signedQuote, receipt.request, Date.now(), true), receipt);
  const tx = await getBitcoinTransaction(txid, { signal, includeRaw: true });
  const paid = tx.outputs
    .filter((o) => o.address === receipt.depositAddress)
    .reduce((sum, o) => sum + BigInt(o.valueSats), 0n);
  assert(
    paid === BigInt(receipt.amountRaw),
    'The Bitcoin transaction does not pay the exact signed funding amount.',
  );
  return {
    txid: tx.txid,
    amountRaw: String(paid),
    depositAddress: receipt.depositAddress,
    confirmed: tx.confirmed,
    confirmations: tx.confirmations,
    merkleVerified: tx.merkleVerified,
    blockHash: tx.blockHash,
    rawHex: tx.rawHex,
    proof: tx.proof,
    signedQuote: receipt.signedQuote,
    sources: tx.sources,
  };
}
