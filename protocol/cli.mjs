#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { closeSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { parseArgs } from 'node:util';
import { Ledger, FORMAT, transferBytes, validateShape } from './index.mjs';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: Object.fromEntries(
    [
      'bitcoin-rpc',
      'bitcoin-cookie',
      'solana-rpc',
      'ord',
      'confirmations',
      'mint',
      'private',
      'public',
      'intent',
      'key',
    ].map((name) => [name, { type: 'string' }]),
  ),
});
const [command, file] = positionals;
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const print = (value) => console.log(JSON.stringify(value, null, 2));
const required = (name) => {
  if (!values[name]) throw Error('Missing --' + name);
  return values[name];
};

function replay(fixture) {
  const ledger = new Ledger(fixture);
  let previousHeight = -1;
  let previousIndex = -1;
  for (const { height, index, event, tx } of fixture.events) {
    if (
      !Number.isSafeInteger(height) ||
      height < 0 ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      height < previousHeight ||
      (height === previousHeight && index <= previousIndex)
    )
      throw Error('Archive events must be ordered by Bitcoin block and transaction index');
    ledger.apply(event, tx);
    previousHeight = height;
    previousIndex = index;
  }
  return { mode: 'archive-consistency-only', assets: ledger.mints().map((mint) => ledger.snapshot(mint)) };
}

function rpcClient(url, cookie) {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie)
    headers.Authorization = 'Basic ' + Buffer.from(readFileSync(cookie, 'utf8').trim()).toString('base64');
  return async (method, params = []) => {
    const response = await fetch(url, {
      method: 'POST',
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    if (!response.ok) throw Error(method + ' RPC HTTP ' + response.status);
    const answer = await response.json();
    if (answer.error) throw Error(method + ' RPC: ' + answer.error.message);
    return answer.result;
  };
}

async function scan() {
  const bitcoin = rpcClient(required('bitcoin-rpc'), values['bitcoin-cookie']);
  const solana = rpcClient(required('solana-rpc'));
  const confirmations = Number(values.confirmations ?? '6');
  if (!Number.isSafeInteger(confirmations) || confirmations < 1) throw Error('Invalid confirmations');
  const [bitcoinGenesis, solanaGenesis, tip, solanaSlot, firstAvailableSlot] = await Promise.all([
    bitcoin('getblockhash', [0]),
    solana('getGenesisHash'),
    bitcoin('getblockcount'),
    solana('getSlot', [{ commitment: 'finalized' }]),
    solana('getFirstAvailableBlock'),
  ]);
  const heightLimit = tip + 1 - confirmations;
  if (heightLimit < 0) throw Error('Chain shorter than confirmation requirement');
  const tipHash = await bitcoin('getblockhash', [heightLimit]);
  const ledger = new Ledger({ bitcoinGenesis, solanaGenesis });
  const rejected = [];
  const pending = [];
  const outsideSnapshot = [];
  const accepted = [];
  let previous;
  for (let height = 0; height <= heightLimit; height++) {
    const hash = await bitcoin('getblockhash', [height]);
    const block = await bitcoin('getblock', [hash, 2]);
    if ((height && block.previousblockhash !== previous) || block.hash !== hash)
      throw Error('Bitcoin chain changed during scan; replay');
    previous = hash;
    for (const [index, tx] of block.tx.entries()) {
      if (!tx.vin.some((input) => input.txinwitness?.some((w) => w.includes('6f7264')))) continue;
      const raw = tx.hex || (await bitcoin('getrawtransaction', [tx.txid, false, hash]));
      const decoded = JSON.parse(
        execFileSync(values.ord || 'ord', ['decode', '--compact'], {
          input: Buffer.from(raw, 'hex'),
          maxBuffer: 16 * 1024 * 1024,
        }),
      );
      if (decoded.inscriptions.length !== 1) continue;
      const [item] = decoded.inscriptions;
      if (
        item.content_type !== 'application/json' ||
        !item.body ||
        item.body.length > 32768 ||
        item.content_encoding
      )
        continue;
      let event;
      try {
        event = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(item.body, 'hex')));
      } catch {
        continue;
      }
      if (event?.protocol !== FORMAT || (values.mint && event.mint !== values.mint)) continue;
      const ref = { height, index, inscription: tx.txid + 'i0' };
      try {
        validateShape(event);
      } catch (e) {
        rejected.push({ ...ref, reason: e.message });
        continue;
      }
      let evidence;
      if (event.op === 'genesis' || event.op === 'claim') {
        const signature = event.op === 'genesis' ? event.launchTx : event.burnTx;
        evidence = await solana('getTransaction', [
          signature,
          { commitment: 'finalized', encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 },
        ]);
        if (!evidence || evidence.slot > solanaSlot) {
          // A full-history node can distinguish absence at our snapshot from pruned data.
          if (evidence || firstAvailableSlot === 0) outsideSnapshot.push({ ...ref, signature });
          else pending.push({ ...ref, signature });
          continue;
        }
      }
      try {
        ledger.apply(event, evidence);
        accepted.push({ ...ref, op: event.op, mint: event.mint });
      } catch (e) {
        rejected.push({ ...ref, reason: e.message });
      }
    }
  }
  if ((await bitcoin('getblockhash', [heightLimit])) !== tipHash)
    throw Error('Bitcoin chain changed during scan; replay');
  const complete = pending.length === 0;
  return {
    mode: 'node-replay',
    complete,
    bitcoinGenesis,
    solanaGenesis,
    solanaSlot,
    height: heightLimit,
    block: tipHash,
    accepted,
    rejected,
    pending,
    outsideSnapshot,
    assets: complete ? ledger.mints().map((mint) => ledger.snapshot(mint)) : [],
  };
}

async function main() {
  if (command === 'bitcoin-allocation') {
    const { verifyAllocationVector } = await import('../mainnet/bitcoin-allocation.mjs');
    return print(await verifyAllocationVector(readJson(file)));
  }
  if (command === 'bitcoin-receipt') {
    const { verifyBitcoinOwnerReceipt } = await import('../mainnet/bitcoin-owner-receipt.mjs');
    const receipt = readJson(file);
    return print(verifyBitcoinOwnerReceipt(receipt.bitcoinOwnerReceipt ?? receipt, positionals[2]));
  }
  if (command === 'genesis-vector') {
    const { verifyGenesisVector } = await import('../mainnet/launch-vector.mjs');
    const vector = readJson(file);
    const { proof, ...verified } = verifyGenesisVector(vector);
    return print({ scope: vector.scope, inscription: vector.bitcoin.inscriptionId, ...verified });
  }
  if (command === 'replay') return print(replay(readJson(file)));
  if (command === 'scan') {
    const report = await scan();
    print(report);
    if (!report.complete) process.exitCode = 2;
    return;
  }
  if (command === 'keygen') {
    const destination = required('private');
    const publicPath = required('public');
    const { publicKey, privateKey } = generateKeyPairSync('ml-dsa-44');
    const pub = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const opened = new Map();
    try {
      opened.set(destination, openSync(destination, 'wx', 0o600));
      opened.set(publicPath, openSync(publicPath, 'wx', 0o644));
      writeFileSync(opened.get(destination), privateKey.export({ format: 'pem', type: 'pkcs8' }));
      writeFileSync(opened.get(publicPath), pub + '\n');
    } catch (error) {
      for (const path of opened.keys()) unlinkSync(path);
      throw error;
    } finally {
      for (const descriptor of opened.values()) closeSync(descriptor);
    }
    return;
  }
  if (command === 'sign-transfer') {
    const event = readJson(required('intent'));
    if (event.op !== 'transfer' || 'signature' in event) throw Error('Expected unsigned transfer intent');
    const privateKey = createPrivateKey(readFileSync(required('key')));
    const owner = createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).toString('base64');
    if (event.owner !== owner) throw Error('Signing key does not match owner');
    event.signature = sign(null, transferBytes(event), privateKey).toString('base64');
    validateShape(event);
    print(event);
    return;
  }
  throw Error(
    'Commands: bitcoin-allocation FILE | bitcoin-receipt FILE [INSCRIPTION] | genesis-vector FILE | replay FILE | scan --bitcoin-rpc URL --solana-rpc URL [--bitcoin-cookie FILE] [--ord PATH] [--mint MINT] | keygen --private FILE --public FILE | sign-transfer --intent FILE --key FILE',
  );
}

try {
  await main();
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
