// Read-only Bitcoin mainnet terminal. Chain selection is based on public Esplora
// indexes. A header's work and its commitments are independently checked locally.
import { Buffer } from 'buffer';
import { Block, Transaction, address, networks } from 'bitcoinjs-lib';
import { sha256 } from '@noble/hashes/sha2.js';

export const BITCOIN_GENESIS = '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f';
export const EXAMPLE_INSCRIPTION = '521f8eccffa4c41a3a7728dd012ea5a4a02feed81f41159231251ecf1e5c79dai0';
const providers = ['https://mempool.space/api', 'https://blockstream.info/api'];
const explorer = 'https://mempool.space';
const hexHash = /^[0-9a-f]{64}$/;
const mainnetLimit = BigInt('0xffff') << 208n;
const maxBlockBytes = 4_000_000;
const bodyLimit = 65_536;
class ProofError extends Error {}
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function requireProof(value, message) { if (!value) throw new ProofError(message); }
function hex(bytes) { return Buffer.from(bytes).toString('hex'); }
function displayHash(bytes) { return hex(Uint8Array.from(bytes).reverse()); }
function internalHash(value) { return Buffer.from(value, 'hex').reverse(); }
function hash256(bytes) { return sha256(sha256(bytes)); }
function equal(a, b) { return a.length === b.length && a.every((byte, i) => byte === b[i]); }
function inputHash(value) {
  if (!hexHash.test(value)) throw Error('Enter a 64-character Bitcoin transaction ID or block hash.');
  return value;
}

async function resource(base, path, type, options = {}) {
  const timer = AbortSignal.timeout(type === 'raw' ? 20_000 : 7500);
  const signal = options.signal ? AbortSignal.any([options.signal, timer]) : timer;
  const response = await (options.fetchImpl || fetch)(base + path, { signal, cache: 'no-store' });
  if (!response.ok) throw new HttpError(response.status, 'Bitcoin data service returned HTTP ' + response.status + '.');
  if (type === 'raw') {
    requireProof(Number(response.headers.get('content-length') || 0) <= maxBlockBytes, 'Bitcoin payload exceeds the block size limit.');
    const bytes = new Uint8Array(await response.arrayBuffer());
    requireProof(bytes.length > 0 && bytes.length <= maxBlockBytes, 'Invalid Bitcoin payload size.');
    return bytes;
  }
  return type === 'json' ? response.json() : (await response.text()).trim();
}

async function withProvider(options, fn) {
  const errors = [];
  for (const base of providers) {
    options.signal?.throwIfAborted();
    try {
      const genesis = await resource(base, '/block-height/0', 'text', options);
      requireProof(genesis === BITCOIN_GENESIS, 'Provider did not return the Bitcoin mainnet genesis block.');
      return await fn(base);
    } catch (error) {
      options.signal?.throwIfAborted();
      if (error instanceof ProofError) throw error;
      errors.push(error);
    }
  }
  if (errors.every(error => error.status === 404)) throw Error('Record not found on Bitcoin mainnet.');
  throw Error('Bitcoin mainnet data is unavailable. ' + errors.at(-1).message);
}

export function verifyBitcoinHeader(headerHex, blockHash) {
  requireProof(typeof headerHex === 'string' && /^[0-9a-f]{160}$/i.test(headerHex), 'Invalid Bitcoin block header.');
  const header = Block.fromHex(headerHex);
  const exponent = header.bits >>> 24;
  const mantissa = header.bits & 0x7fffff;
  requireProof(exponent > 0 && exponent <= 32 && !(header.bits & 0x800000) && mantissa > 0, 'Invalid proof-of-work target.');
  const target = exponent <= 3 ? BigInt(mantissa) >> BigInt(8 * (3 - exponent))
    : BigInt(mantissa) << BigInt(8 * (exponent - 3));
  requireProof(header.getId() === blockHash && target > 0n && target <= mainnetLimit && BigInt('0x' + blockHash) <= target,
    'Block header hash or proof of work does not match.');
  return { merkleRoot: displayHash(header.merkleRoot), previousBlockHash: displayHash(header.prevHash), timestamp: header.timestamp };
}

export function verifyBitcoinInclusion(txid, proof, block) {
  inputHash(txid);
  requireProof(proof?.block_height === block.height && Number.isSafeInteger(proof.pos) && proof.pos >= 0 &&
    proof.pos < block.txCount && Array.isArray(proof.merkle) &&
    proof.merkle.length === Math.ceil(Math.log2(block.txCount)), 'Invalid Bitcoin transaction Merkle proof.');
  let digest = internalHash(txid), position = proof.pos, width = block.txCount;
  for (const hash of proof.merkle) {
    requireProof(hexHash.test(hash), 'Invalid Bitcoin Merkle branch element.');
    const sibling = internalHash(hash);
    if (position % 2 === 0 && position + 1 >= width) requireProof(equal(digest, sibling), 'Invalid duplicated Merkle leaf.');
    else requireProof(!equal(digest, sibling), 'Ambiguous duplicated Bitcoin Merkle branch.');
    digest = hash256(Buffer.concat(position % 2 ? [sibling, digest] : [digest, sibling]));
    position = Math.floor(position / 2); width = Math.ceil(width / 2);
  }
  requireProof(displayHash(digest) === block.merkleRoot, 'Transaction does not match the Bitcoin header Merkle root.');
}

async function blockAt(base, hash, options) {
  inputHash(hash);
  const [meta, headerHex] = await Promise.all([
    resource(base, '/block/' + hash, 'json', options),
    resource(base, '/block/' + hash + '/header', 'text', options),
  ]);
  const header = verifyBitcoinHeader(headerHex, hash);
  requireProof(meta.id === hash && Number.isSafeInteger(meta.height) && meta.height >= 0 &&
    Number.isSafeInteger(meta.tx_count) && meta.tx_count > 0 && meta.tx_count <= 100000 &&
    meta.merkle_root === header.merkleRoot, 'Block metadata is inconsistent with its header.');
  const other = providers.find(url => url !== base);
  const [active, tipText, second] = await Promise.all([
    resource(base, '/block-height/' + meta.height, 'text', options),
    resource(base, '/blocks/tip/height', 'text', options),
    resource(other, '/block-height/' + meta.height, 'text', options).catch(() => null),
  ]);
  options.signal?.throwIfAborted();
  requireProof(active === hash, 'This block is no longer on the provider’s active Bitcoin chain.');
  if (second !== null) requireProof(second === hash, 'The two Bitcoin sources disagree about the active block. Retry after they synchronize.');
  const tip = Number(tipText);
  requireProof(/^\d+$/.test(tipText) && Number.isSafeInteger(tip) && tip >= meta.height, 'The Bitcoin source returned an inconsistent tip height.');
  return {
    network: 'Bitcoin mainnet', type: 'block', blockHash: hash, height: meta.height, tipHeight: tip,
    confirmations: tip - meta.height + 1, txCount: meta.tx_count, ...header, headerHex,
    proofOfWorkVerified: true, crossChecked: second !== null, sources: second === null ? [base] : [base, other],
    explorerUrl: explorer + '/block/' + hash,
  };
}
export async function getBitcoinTip(options = {}) {
  return withProvider(options, async base => {
    const hash = await resource(base, '/blocks/tip/hash', 'text', options);
    return { ...(await blockAt(base, hash, options)), type: 'tip' };
  });
}
export async function getBitcoinBlock(value, options = {}) {
  const input = String(value).trim().toLowerCase();
  const byHeight = /^\d{1,9}$/.test(input);
  if (!byHeight) inputHash(input);
  return withProvider(options, async base => {
    const hash = byHeight ? await resource(base, '/block-height/' + Number(input), 'text', options) : input;
    return blockAt(base, hash, options);
  });
}

// Esplora returns ten descending headers in one request. Reconstruct each header so
// no indexer-supplied previous-hash mapping can stand in for chain ancestry.
export async function verifyConfirmationPath(anchor, checkpoint, options = {}) {
  requireProof(checkpoint.height === anchor.blockHeight + 5, 'The inventory checkpoint requires six blocks.');
  return withProvider(options, async base => {
    const rows = await resource(base, '/blocks/' + checkpoint.height, 'json', options);
    requireProof(Array.isArray(rows) && rows.length >= 6, 'Bitcoin inventory header path is incomplete.');
    let expected = checkpoint.blockHash;
    for (let offset=0; offset<6; offset++) {
      const row=rows[offset];
      requireProof(row.height===checkpoint.height-offset && row.id===expected &&
        hexHash.test(row.previousblockhash) && hexHash.test(row.merkle_root), 'Bitcoin inventory header ancestry differs.');
      const block = new Block();
      block.version=row.version|0;
      block.prevHash=internalHash(row.previousblockhash);
      block.merkleRoot=internalHash(row.merkle_root);
      block.timestamp=row.timestamp;
      block.bits=row.bits;
      block.nonce=row.nonce;
      const verified=verifyBitcoinHeader(block.toHex(true),row.id);
      if(offset===5) requireProof(row.id===anchor.blockHash, 'The checkpoint does not descend from the inventory anchor.');
      expected=verified.previousBlockHash;
    }
    return true;
  });
}

// Preserve literal data pushes. Normalizing an OP_PUSHNUM into the byte 1
// makes it impossible to distinguish cursed inscriptions from canonical fields.
function instructions(script) {
  const code = [];
  for (let offset = 0; offset < script.length;) {
    const op = script[offset++];
    if (op > 78) { code.push(op); continue; }
    let size = op;
    if (op >= 76) {
      const n = 1 << (op - 76);
      if (offset + n > script.length) return [];
      size = 0;
      for (let j = 0; j < n; j++) size += script[offset++] * 256 ** j;
    }
    if (size > script.length - offset) return [];
    code.push(script.subarray(offset, offset + size)); offset += size;
  }
  return code;
}
function empty(op) { return op instanceof Uint8Array && op.length === 0; }
function decodeEnvelope(payload, canonical) {
  const fields = new Map();
  let i = 0;
  for (; i < payload.length && !empty(payload[i]); i += 2) {
    if (i + 1 >= payload.length) { canonical = false; break; }
    const tag = hex(payload[i]);
    if (fields.has(tag)) canonical = false;
    else fields.set(tag, payload[i + 1]);
  }
  const hasBody = i < payload.length && empty(payload[i]);
  const chunks = hasBody ? payload.slice(i + 1) : [];
  const bodySize = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const body = hasBody && bodySize <= bodyLimit ? new Uint8Array(Buffer.concat(chunks)) : null;
  const contentType = fields.has('01') ? new TextDecoder().decode(fields.get('01')).slice(0, 255) : null;
  let protocol = null;
  if (body && contentType?.split(';')[0] === 'application/json') {
    try {
      const json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      if (typeof json?.protocol === 'string') protocol = json.protocol.slice(0, 80);
    } catch { /* Unrecognized text is still an inscription. */ }
  }
  return { contentType, body, bodySize, protocol,
    canonicalEnvelope: canonical && hasBody && fields.size === 1 && fields.has('01') };
}

export function findBitcoinEnvelopes(tx) {
  const result = [];
  for (const [inputIndex, input] of tx.ins.entries()) {
    const witness = [...input.witness];
    if (witness.length >= 2 && witness.at(-1)[0] === 0x50) witness.pop();
    const control = witness.at(-1);
    if (witness.length < 2 || (control[0] & 0xfe) !== 0xc0 || control.length < 33 ||
      control.length > 4129 || (control.length - 33) % 32 !== 0) continue;
    const code = instructions(witness.at(-2));
    for (let i = 0; i + 2 < code.length; i++) {
      if (!empty(code[i]) || code[i + 1] !== 0x63 || !(code[i + 2] instanceof Uint8Array) ||
        hex(code[i + 2]) !== '6f7264') continue;
      let canonical = !empty(code[i - 1]);
      const payload = [];
      for (i += 3; i < code.length; i++) {
        const op = code[i];
        if (op === 0x68) {
          result.push({ index: result.length, inputIndex, ...decodeEnvelope(payload, canonical) });
          break;
        }
        if (op instanceof Uint8Array) payload.push(op);
        else if (op === 0x4f || (op >= 0x51 && op <= 0x60)) {
          canonical = false; payload.push(Uint8Array.of(op === 0x4f ? 129 : op - 0x50));
        } else break;
      }
    }
  }
  return result;
}

export function verifyBitcoinWitness(rawBlock, tx, block, proof) {
  // Buffer.slice is a zero-copy view. The bitcoinjs parser takes one suffix
  // slice per transaction, so using Uint8Array.slice here has quadratic cost.
  const bytes = Buffer.from(rawBlock.buffer, rawBlock.byteOffset, rawBlock.byteLength);
  const parsed = Block.fromBuffer(bytes);
  const txs = parsed.transactions;
  requireProof(parsed.getId() === block.blockHash && txs?.length === block.txCount &&
    txs[0].isCoinbase() && txs[0].ins[0].witness.length === 1 &&
    txs[0].ins[0].witness[0].length === 32, 'Missing Bitcoin witness commitment.');
  const commitment = txs[0].outs.filter(out => out.script.length >= 38 &&
    hex(out.script.subarray(0, 6)) === '6a24aa21a9ed').at(-1)?.script.subarray(6, 38);
  requireProof(commitment && equal(Block.calculateMerkleRoot(txs), parsed.merkleRoot) &&
    equal(Block.calculateMerkleRoot(txs, true), commitment) &&
    txs[proof.pos] && equal(txs[proof.pos].toBuffer(), tx.toBuffer()),
    'Reveal bytes do not match the Bitcoin block’s witness commitment.');
}

function outputAddress(script) {
  // Encoding witness destinations does not require an optional secp256k1 backend.
  if (script.length >= 4 && script[1] === script.length - 2) {
    const version = script[0] === 0 ? 0 : script[0] - 0x50;
    if (version >= 0 && version <= 16 && (script[0] === 0 || script[0] >= 0x51) && script.length <= 42) {
      try { return address.toBech32(script.subarray(2), version, 'bc'); } catch { /* Nonstandard output. */ }
    }
  }
  try { return address.fromOutputScript(script, networks.bitcoin); } catch { return null; }
}
async function markTaprootInputs(base, tx, envelopes, requestedIndex, options) {
  // A batch inscription can contain thousands of inputs. Check the explicitly
  // requested input first; keep the other lookups bounded in the generic view.
  const groups = new Map();
  for (const item of envelopes) {
    if (!groups.has(item.inputIndex)) groups.set(item.inputIndex, []);
    groups.get(item.inputIndex).push(item);
  }
  const wanted = envelopes[requestedIndex]?.inputIndex;
  const indexes = [...groups.keys()];
  if (wanted !== undefined) indexes.unshift(...indexes.splice(indexes.indexOf(wanted), 1));
  const previousTransactions = new Map();
  for (const [i, index] of indexes.entries()) {
    let taproot = null;
    if (i < 8) {
      const input = tx.ins[index], previousId = displayHash(input.hash);
      let previous = previousTransactions.get(previousId);
      if (!previous) {
        const bytes = await resource(base, '/tx/' + previousId + '/raw', 'raw', options);
        previous = Transaction.fromBuffer(bytes);
        requireProof(previous.getId() === previousId, 'Input transaction does not match the referenced previous output.');
        previousTransactions.set(previousId, previous);
      }
      const script = previous.outs[input.index]?.script;
      taproot = script?.length === 34 && script[0] === 0x51 && script[1] === 32;
    }
    for (const item of groups.get(index)) {
      item.taprootInput = taproot;
      item.canonicalEnvelope &&= taproot === true;
    }
  }
}

export async function getBitcoinTransaction(value, options = {}) {
  const input = String(value).trim().toLowerCase();
  const match = /^([0-9a-f]{64})(?:i(0|[1-9]\d{0,8}))?$/.exec(input);
  if (!match) throw Error('Enter a Bitcoin transaction ID or an inscription ID ending in i and an index.');
  const txid = match[1];
  const requestedIndex = match[2] === undefined ? null : Number(match[2]);
  return withProvider(options, async base => {
    const [raw, status] = await Promise.all([
      resource(base, '/tx/' + txid + '/raw', 'raw', options),
      resource(base, '/tx/' + txid + '/status', 'json', options),
    ]);
    const tx = Transaction.fromBuffer(raw);
    requireProof(tx.getId() === txid && typeof status.confirmed === 'boolean', 'Raw transaction or confirmation status is inconsistent.');
    const inscriptions = findBitcoinEnvelopes(tx).map(item => {
      const id = txid + 'i' + item.index;
      return { ...item, id, explorerUrl: 'https://ordinals.com/inscription/' + id };
    });
    if (requestedIndex !== null && !inscriptions[requestedIndex]) throw new ProofError('The requested inscription index is absent from this reveal.');
    const result = {
      type: 'transaction', network: 'Bitcoin mainnet', txid, confirmed: status.confirmed, confirmations: 0,
      merkleVerified: false, witnessVerified: false, crossChecked: false, requestedIndex, inscriptions,
      outputs: tx.outs.map((out, index) => ({ index, address: outputAddress(out.script), valueSats: String(out.value) })),
      explorerUrl: explorer + '/tx/' + txid, sources: [base],
    };
    if (options.includeRaw) result.rawHex = tx.toHex();
    if (inscriptions.length) await markTaprootInputs(base, tx, inscriptions, requestedIndex, options);
    if (requestedIndex !== null && !inscriptions[requestedIndex].taprootInput) throw new ProofError('The specified envelope is not in a Taproot spend.');
    if (!status.confirmed) return result;
    const [block, proof] = await Promise.all([
      blockAt(base, status.block_hash, options),
      resource(base, '/tx/' + txid + '/merkle-proof', 'json', options),
    ]);
    requireProof(block.height === status.block_height, 'Transaction block height mismatch.');
    verifyBitcoinInclusion(txid, proof, block);
    const needsWitness = inscriptions.length > 0 || (options.verifyWitness && tx.hasWitnesses());
    if (needsWitness) {
      const rawBlock = await resource(base, '/block/' + block.blockHash + '/raw', 'raw', options);
      verifyBitcoinWitness(rawBlock, tx, block, proof);
    }
    return { ...result, merkleVerified: true, witnessVerified: Boolean(needsWitness),
      confirmations: block.confirmations, height: block.height, blockHeight: block.height, blockHash: block.blockHash,
      tipHeight: block.tipHeight, timestamp: block.timestamp, merkleRoot: block.merkleRoot,
      proofOfWorkVerified: true, crossChecked: block.crossChecked, sources: block.sources,
      proof: { headerHex: block.headerHex, merkle: proof.merkle, pos: proof.pos, txCount: block.txCount } };
  });
}
export async function lookupBitcoin(value, options = {}) {
  const text = String(value ?? '').trim().toLowerCase();
  if (text === 'tip' || !text) return getBitcoinTip(options);
  if (/^\d{1,9}$/.test(text)) return getBitcoinBlock(text, options);
  if (/^0{8}[0-9a-f]{56}$/.test(text)) {
    // A transaction hash can also begin with eight zeroes.
    try { return await getBitcoinBlock(text, options); }
    catch (error) { if (error.message !== 'Record not found on Bitcoin mainnet.') throw error; }
  }
  return getBitcoinTransaction(text, options);
}

// Esplora network estimates and observations. A block list is an index view;
// getBitcoinBlock performs the independent header and active-chain checks.
const nonnegativeInteger = value => Number.isSafeInteger(value) && value >= 0;
export async function getRecentBitcoinBlocks(options = {}) {
  return withProvider(options, async source => {
    const data = await resource(source, '/blocks', 'json', options);
    requireProof(Array.isArray(data) && data.length > 0 && data.length <= 32, 'Invalid Bitcoin block list.');
    const blocks = data.slice(0, 6).map((block, index) => {
      requireProof(hexHash.test(block.id) && nonnegativeInteger(block.height) &&
        nonnegativeInteger(block.timestamp) && nonnegativeInteger(block.tx_count) && block.tx_count > 0 &&
        nonnegativeInteger(block.weight) && block.weight > 0 && block.weight <= 4_000_000,
        'Invalid block summary.');
      if (index > 0) requireProof(data[index - 1].previousblockhash === block.id &&
        data[index - 1].height === block.height + 1, 'The returned block list is discontinuous.');
      return { height: block.height, hash: block.id, timestamp: block.timestamp,
        transactions: block.tx_count, weight: block.weight };
    });
    return { blocks, source };
  });
}

export async function getBitcoinFeeEstimates(options = {}) {
  return withProvider(options, async source => {
    const data = await resource(source, '/fee-estimates', 'json', options);
    const estimates = [1, 3, 6, 144].map(target => ({ target, rate: data?.[target] }));
    requireProof(estimates.every(({ rate }) => Number.isFinite(rate) && rate >= 0), 'Invalid fee estimate.');
    return { estimates, source };
  });
}

export async function getBitcoinMempool(options = {}) {
  return withProvider(options, async source => {
    const data = await resource(source, '/mempool', 'json', options);
    requireProof(data && [data.count, data.vsize, data.total_fee].every(nonnegativeInteger),
      'Invalid Bitcoin mempool totals.');
    return { transactions: data.count, vbytes: data.vsize, totalFeeSats: data.total_fee, source };
  });
}
