// The original browser retains the signed public transaction until activation. No private key is persisted.
import { Buffer } from 'buffer';
import bs58 from 'bs58';
import { Keypair, PublicKey, Transaction, VersionedTransaction } from '@solana/web3.js';
import { DynamicBondingCurveClient } from '@meteora-ag/dynamic-bonding-curve-sdk';
import { MAINNET, mainnetConnection, readConfigProof, decodeConfigProof } from './meteora.mjs';
import { configurationParameters } from './configuration.mjs';
import { MAINNET_SUPPLY } from './preset.mjs';
import { policyTradingFeeBps } from './trading-fee.mjs';
import { isLoopback, saveLocalTemplate, getMainnetTemplateByConfig, getMainnetTemplateForFee } from './template.mjs';

const receiptKey = 'kilnmark:mainnet:operator:receipt:1';
const sessions = new WeakMap();
function check(valid, message) {
  if (!valid) throw Error(message);
}
function local() {
  check(isLoopback(), 'Open the operator on localhost.');
}
function checkTerms(proof, input, { finalized = false } = {}) {
  check(proof.quoteMint === MAINNET.wbtcMint && proof.decimals === MAINNET_SUPPLY.decimals &&
    proof.fixedTokenSupplyFlag === 1 && proof.tokenType === 0 && proof.tokenUpdateAuthority === 1 &&
    proof.migrationOption === 1 && proof.solanaAllocation === MAINNET_SUPPLY.solanaAllocation &&
    proof.postMigrationSupply === MAINNET_SUPPLY.solanaAllocation && proof.feeClaimer === input.feeClaimer &&
    proof.leftoverReceiver === input.leftoverReceiver &&
    ((finalized && proof.feeBps === null) || proof.feeBps === policyTradingFeeBps(input.curve)),
    'Configuration differs from the fixed supply, WBTC quote, authority, graduation or authorized recipients.');
}
function publicInput(policy, payer, config) {
  return {
    payer, config, feeClaimer: policy.feeClaimer, leftoverReceiver: policy.leftoverReceiver,
    cap: MAINNET_SUPPLY.cap, solanaAllocation: MAINNET_SUPPLY.solanaAllocation, curve: policy.curve,
  };
}
async function makeTransaction(conn, input, blockhash, options) {
  const client = new DynamicBondingCurveClient(conn, 'finalized');
  const tx = await client.partner.createConfig2(configurationParameters(input, options));
  tx.feePayer = new PublicKey(input.payer);
  tx.recentBlockhash = blockhash;
  return tx;
}
export function savedConfigurationReceipt() {
  local();
  let json;
  try { json = globalThis.localStorage.getItem(receiptKey); }
  catch { throw Error('Browser storage is unavailable. Enable storage for this localhost origin or recover in another browser.'); }
  if (json === null) return null;
  try {
    parseImportedConfiguration(json);
    return JSON.parse(json);
  } catch {
    throw Error('The stored configuration receipt is damaged. Import a finalized receipt to recover it.');
  }
}

// Bound untrusted recovery data before decoding addresses, BN values or a transaction.
const fileLimit = 32768;
export function parseImportedConfiguration(text) {
  check(typeof text === 'string' && text.length <= fileLimit && Buffer.byteLength(text) <= fileLimit,
    'Configuration receipt must be a JSON file under 32 KiB.');
  let value;
  try { value = JSON.parse(text); } catch { throw Error('The configuration receipt is not valid JSON.'); }
  let nodes = 0;
  function bounded(v, depth) {
    check(++nodes <= 600 && depth <= 10, 'The receipt is too complex.');
    if (v === null || typeof v === 'boolean') return;
    if (typeof v === 'number') return check(Number.isFinite(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER, 'Invalid numeric receipt field.');
    if (typeof v === 'string') return check(v.length <= 3000, 'Oversized receipt field.');
    check(typeof v === 'object' && Object.keys(v).length <= 64, 'Unexpected receipt field.');
    for (const [k, child] of Object.entries(v)) {
      check(k.length <= 80 && !['__proto__','prototype','constructor'].includes(k), 'Unexpected receipt property.');
      bounded(child, depth + 1);
    }
  }
  bounded(value, 0);
  check(value && typeof value === 'object' && value.input && typeof value.input === 'object', 'Missing configuration policy.');
  check(typeof value.wire === 'string' && value.wire.length > 0 && value.wire.length <= 1644 &&
    typeof value.signature === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(value.signature) && bs58.decode(value.signature).length === 64 &&
    /^[a-f0-9]{64}$/.test(value.configHash) && typeof value.blockhash === 'string' &&
    Number.isSafeInteger(value.lastValidBlockHeight) && value.lastValidBlockHeight > 0, 'Invalid signed receipt fields.');
  for (const key of ['payer','config','feeClaimer','leftoverReceiver']) {
    check(typeof value.input[key] === 'string' && new PublicKey(value.input[key]).toBase58() === value.input[key], 'Invalid configuration address.');
  }
  check(new PublicKey(value.blockhash).toBase58() === value.blockhash, 'Invalid configuration blockhash.');
  // Discard untrusted simulation display data, costs, URLs and unrelated file fields.
  return { input: value.input, blockhash:value.blockhash, lastValidBlockHeight:value.lastValidBlockHeight,
    configHash:value.configHash, signature:value.signature, wire:value.wire };
}

// One explicitly entered policy and the actual mainnet payer are bound into the simulated instruction.
export async function reviewConfiguration(policy, walletAddress) {
  local();
  const tier = policyTradingFeeBps(policy.curve);
  check(!getMainnetTemplateForFee(tier), 'This trading fee already has an active configuration.');
  const payer = new PublicKey(walletAddress);
  const signer = Keypair.generate();
  const input = publicInput(structuredClone(policy), payer.toBase58(), signer.publicKey.toBase58());
  configurationParameters(input);
  const conn = await mainnetConnection();
  const [{ blockhash, lastValidBlockHeight }, before, existing] = await Promise.all([
    conn.getLatestBlockhash('confirmed'), conn.getBalanceAndContext(payer, 'confirmed'),
    conn.getAccountInfo(signer.publicKey, 'finalized'),
  ]);
  check(!existing, 'The new config address is already in use.');
  check(before.value > 0, 'This wallet needs mainnet SOL to pay the configuration rent and network fee.');
  const tx = await makeTransaction(conn, input, blockhash);
  const unsigned = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
  const [fee, simulation] = await Promise.all([
    conn.getFeeForMessage(tx.compileMessage(), 'confirmed'),
    conn.simulateTransaction(VersionedTransaction.deserialize(unsigned), {
      commitment: 'confirmed', sigVerify: false, minContextSlot: before.context.slot,
      accounts: { encoding: 'base64', addresses: [input.payer, input.config] },
    }),
  ]);
  const failure = simulation.value.logs?.find(line => /insufficient lamports|insufficient funds/i.test(line));
  check(!simulation.value.err, 'Configuration simulation failed. ' + (failure || JSON.stringify(simulation.value.err)));
  const [payerAfter, configAfter] = simulation.value.accounts || [];
  check(Number.isSafeInteger(payerAfter?.lamports) && Number.isSafeInteger(before.value) &&
    Number.isSafeInteger(fee.value) && before.value - payerAfter.lamports >= fee.value &&
    configAfter?.owner === MAINNET.dbcProgram && configAfter.data?.[1] === 'base64',
    'Could not verify the simulated cost and configuration account.');
  const supplyProof = decodeConfigProof(new DynamicBondingCurveClient(conn, 'finalized'), signer.publicKey, {
    executable: configAfter.executable, owner: new PublicKey(configAfter.owner),
    data: Buffer.from(configAfter.data[0], 'base64'),
  }, simulation.context.slot);
  checkTerms(supplyProof, input);
  const review = { input, blockhash, lastValidBlockHeight, networkFeeLamports: fee.value,
    simulatedDebitLamports: before.value - payerAfter.lamports, simulationSlot: simulation.context.slot,
    configHash: supplyProof.configHash, simulatedConfiguration: supplyProof, unsigned: unsigned.toString('base64') };
  sessions.set(review, { signer, snapshot: JSON.stringify(review) });
  return review;
}

export async function signConfiguration(review, wallet) {
  local();
  const session = sessions.get(review);
  check(session?.snapshot === JSON.stringify(review), 'Review the configuration again before signing.');
  check(wallet.publicKey?.toBase58() === review.input.payer, 'Reconnect the wallet that reviewed this configuration.');
  const conn = await mainnetConnection();
  check(await conn.getBlockHeight('confirmed') < review.lastValidBlockHeight, 'The review expired. Request a fresh simulation.');
  const existing = savedConfigurationReceipt();
  if (existing) {
    const { state } = await inspectWithConnection(conn, existing);
    check((state === 'finalized' && getMainnetTemplateByConfig(existing.input.config, existing.configHash)) || ['expired', 'failed'].includes(state), 'A saved configuration already exists. Resume it before signing a replacement.');
  }
  const tx = Transaction.from(Buffer.from(review.unsigned, 'base64'));
  const message = tx.serializeMessage();
  tx.partialSign(session.signer);
  const signed = await wallet.signTransaction(tx);
  check(signed.serializeMessage().equals(message) && signed.verifySignatures(), 'The wallet changed the review or a required signature is absent.');
  const receipt = { ...review, signature: bs58.encode(signed.signature), wire: signed.serialize().toString('base64') };
  check(JSON.stringify(existing) === JSON.stringify(savedConfigurationReceipt()), 'Another tab saved a configuration. Resume its receipt first.');
  globalThis.localStorage.setItem(receiptKey, JSON.stringify(receipt));
  sessions.delete(review);
  return receipt;
}

function originalReceipt(receipt) {
  local();
  check(receipt && JSON.stringify(receipt) === JSON.stringify(savedConfigurationReceipt()),
    'Use the saved configuration receipt from the signing browser.');
}
export async function validateConfigurationWire(conn, receipt) {
  const raw = Buffer.from(receipt.wire, 'base64');
  check(raw.length <= 1232 && raw.toString('base64') === receipt.wire, 'Invalid configuration transaction encoding.');
  const signed = Transaction.from(raw);
  check(signed.verifySignatures() && signed.signature && bs58.encode(signed.signature) === receipt.signature,
    'The configuration signatures do not match.');
  // Rebuild the sole allowed instruction, account metas and all economic parameters.
  const expected = await makeTransaction(conn, receipt.input, receipt.blockhash, { replaySignedPolicy: true });
  check(signed.serializeMessage().equals(expected.serializeMessage()), 'Signed transaction differs from the displayed configuration policy.');
  return raw;
}

async function inspectWithConnection(conn, receipt) {
  await validateConfigurationWire(conn, receipt);
  const response = await conn.getSignatureStatuses([receipt.signature], { searchTransactionHistory: true });
  const status = response.value[0];
  if (!status) {
    const [height, config] = await Promise.all([conn.getBlockHeight('finalized'),
      conn.getAccountInfo(new PublicKey(receipt.input.config), 'finalized')]);
    if (config) return { state: 'unresolved', detail: 'The configuration exists. Waiting for the RPC to return its creation signature.' };
    return height > receipt.lastValidBlockHeight
      ? { state: 'expired', detail: 'The blockhash expired and the configuration account is absent at finalized commitment.' }
      : { state: 'signed', detail: 'Signed and saved on this browser. Ready for submission.' };
  }
  if (status.confirmationStatus !== 'finalized') return { state: 'pending', detail: 'Awaiting finalized Solana confirmation.' };
  if (status.err) return { state: 'failed', detail: 'The finalized transaction failed. ' + JSON.stringify(status.err) };
  const [proof, history] = await Promise.all([readConfigProof(receipt.input.config),
    conn.getTransaction(receipt.signature, { commitment: 'finalized', maxSupportedTransactionVersion: 0 })]);
  if (!history) return { state:'unresolved', detail:'Finalized configuration creation history is unavailable from this RPC.' };
  const signed = Transaction.from(Buffer.from(receipt.wire,'base64'));
  check(history.slot === status.slot && history.meta?.err === null &&
    Buffer.from(history.transaction.message.serialize()).equals(signed.serializeMessage()) &&
    history.transaction.signatures.length === signed.signatures.length &&
    signed.signatures.every((signature,i) => bs58.encode(signature.signature) === history.transaction.signatures[i]),
    'The finalized transaction differs from the signed configuration receipt.');

  check(proof.slot >= status.slot && proof.configHash === receipt.configHash,
    'Finalized account differs from the reviewed simulated bytes.');
  checkTerms(proof, receipt.input, { finalized: true });
  const template = { config: proof.config, configHash: proof.configHash, ...(proof.feeBps != null && { feeBps: proof.feeBps }), cap: MAINNET_SUPPLY.cap,
    solanaAllocation: MAINNET_SUPPLY.solanaAllocation, decimals: MAINNET_SUPPLY.decimals };
  return { state: 'finalized', slot: status.slot, template, proof, detail: 'Finalized configuration matches the reviewed account and wallet signatures.' };
}

export async function checkConfiguration(receipt) {
  originalReceipt(receipt);
  return inspectWithConnection(await mainnetConnection(), receipt);
}
export async function submitConfiguration(receipt) {
  originalReceipt(receipt);
  const conn = await mainnetConnection();
  const result = await inspectWithConnection(conn, receipt);
  if (result.state !== 'signed') return result;
  const signature = await conn.sendRawTransaction(Buffer.from(receipt.wire, 'base64'), {
    skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 3,
  });
  check(signature === receipt.signature, 'RPC returned a different signature. Check the saved transaction.');
  return { state: 'pending', detail: 'Submitted. Waiting for finalized confirmation.' };
}
export async function activateConfiguration(receipt) {
  const result = await checkConfiguration(receipt);
  check(result.state === 'finalized', 'Wait for finalized confirmation before activating.');
  saveLocalTemplate(result.template, { historical: result.proof.feeBps === null });
  return result;
}

// An imported receipt can only inspect or locally recognize a creation that already finalized.
export async function checkImportedConfiguration(text) {
  local();
  const receipt = parseImportedConfiguration(text);
  const result = await inspectWithConnection(await mainnetConnection(), receipt);
  check(result.state === 'finalized', 'A finalized configuration is required for recovery. ' + result.detail);
  return { receipt, ...result };
}
export async function activateImportedConfiguration(text) {
  const result = await checkImportedConfiguration(text);
  saveLocalTemplate(result.template, { historical: result.proof.feeBps === null });
  return result;
}
