// Kilnmark experimental overlay protocol v0.1. Quantities are integer base units.
import { sha256Hex, isMlDsa44Key, verifyMlDsa44 } from './crypto.mjs';

export const FORMAT = 'kilnmark/0.1';
export const SPL_TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const MEMO = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const SYSTEM = '11111111111111111111111111111111';
const MAX_U64 = 18446744073709551615n;
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const layouts = {
  genesis: [
    'protocol',
    'op',
    'solanaGenesis',
    'bitcoinGenesis',
    'mint',
    'name',
    'symbol',
    'decimals',
    'cap',
    'solanaAllocation',
    'owner',
    'launchTx',
  ],
  claim: ['protocol', 'op', 'mint', 'burnTx', 'owner'],
  transfer: [
    'protocol',
    'op',
    'mint',
    'bitcoinGenesis',
    'solanaGenesis',
    'owner',
    'to',
    'amount',
    'nonce',
    'signature',
  ],
};

function check(condition, message) {
  if (!condition) throw new Error(message);
}

// The v0.1 wire schema is a flat object of strings and one bounded integer.
export function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  return (
    '{' +
    Object.keys(value)
      .sort()
      .map((key) => JSON.stringify(key) + ':' + canonical(value[key]))
      .join(',') +
    '}'
  );
}

export function genesisCommitment(genesis) {
  const { launchTx, ...fields } = genesis;
  return sha256Hex(Buffer.from(canonical(fields)));
}

export function transferBytes(transfer) {
  const { signature, ...fields } = transfer;
  return Buffer.from(canonical(fields));
}

function base64(value, maxBytes) {
  check(typeof value === 'string' && value.length <= 4 * Math.ceil(maxBytes / 3), 'Invalid base64 length');
  const bytes = Buffer.from(value, 'base64');
  check(
    bytes.length > 0 && bytes.length <= maxBytes && bytes.toString('base64') === value,
    'Noncanonical base64',
  );
  return bytes;
}

function publicKey(owner) {
  const der = base64(owner, 1400);
  check(isMlDsa44Key(der), 'Expected canonical ML-DSA-44 public key');
  return der;
}

export function keyFingerprint(owner) {
  publicKey(owner);
  return sha256Hex(Buffer.from(owner, 'base64'));
}

function base58Size(value, bytes) {
  if (typeof value !== 'string' || !value.length || value.length > Math.ceil(bytes * 1.37)) return false;
  let n = 0n;
  for (const char of value) {
    const digit = BASE58.indexOf(char);
    if (digit === -1) return false;
    n = n * 58n + BigInt(digit);
  }
  const leadingZeros = value.length - value.replace(/^1+/, '').length;
  return leadingZeros + (n === 0n ? 0 : Math.ceil(n.toString(16).length / 2)) === bytes;
}

function quantity(value) {
  check(
    typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value),
    'Expected canonical unsigned amount',
  );
  const n = BigInt(value);
  check(n <= MAX_U64, 'Amount exceeds u64');
  return n;
}

export function validateShape(event) {
  check(
    event && event.protocol === FORMAT && Object.hasOwn(layouts, event.op),
    'Unknown protocol or operation',
  );
  const fields = layouts[event.op];
  check(
    Object.keys(event).length === fields.length && fields.every((key) => Object.hasOwn(event, key)),
    'Unexpected event fields',
  );
  check(base58Size(event.mint, 32), 'Invalid SPL mint');
  if (event.op !== 'claim') {
    check(
      /^[0-9a-f]{64}$/.test(event.bitcoinGenesis) && base58Size(event.solanaGenesis, 32),
      'Invalid chain identities',
    );
  }
  publicKey(event.owner);
  if (event.op === 'genesis') {
    check(
      typeof event.name === 'string' &&
        event.name.trim() === event.name &&
        Buffer.byteLength(event.name) <= 64 &&
        event.name.length > 0 &&
        !/[\x00-\x1f\x7f]/u.test(event.name),
      'Invalid name',
    );
    check(typeof event.symbol === 'string' && /^[A-Z0-9]{1,12}$/.test(event.symbol), 'Invalid symbol');
    check(Number.isInteger(event.decimals) && event.decimals >= 0 && event.decimals <= 9, 'Invalid decimals');
    check(
      quantity(event.cap) > 0n &&
        quantity(event.solanaAllocation) > 0n &&
        quantity(event.solanaAllocation) <= quantity(event.cap),
      'Invalid genesis allocation',
    );
    check(base58Size(event.launchTx, 64), 'Invalid launch transaction ID');
  } else if (event.op === 'claim') {
    check(base58Size(event.burnTx, 64), 'Invalid burn transaction ID');
  } else {
    publicKey(event.to);
    check(quantity(event.amount) > 0n, 'Transfer amount must be positive');
    quantity(event.nonce);
    check(base64(event.signature, 2420).length === 2420, 'Expected ML-DSA-44 signature');
  }
}

function successfulTx(id, evidence) {
  check(
    evidence && evidence.meta?.err === null && evidence.transaction?.signatures?.[0] === id,
    'Missing or failed Solana transaction',
  );
  const { message } = evidence.transaction;
  check(
    Array.isArray(message?.instructions) && Array.isArray(evidence.meta.innerInstructions),
    'Incomplete parsed transaction evidence',
  );
  return message.instructions;
}

function only(items, message) {
  check(items.length === 1, message);
  return items[0];
}

function memoMatches(instructions, expected) {
  const instruction = only(
    instructions.filter((ix) => ix.programId === MEMO),
    'Expected exactly one top-level memo',
  );
  check(instruction.parsed === expected, 'Wrong Solana memo commitment');
}

export function validateGenesisTransaction(genesis, evidence) {
  const outer = successfulTx(genesis.launchTx, evidence);
  memoMatches(outer, FORMAT + ' genesis ' + genesisCommitment(genesis));
  const all = [...outer, ...evidence.meta.innerInstructions.flatMap((group) => group.instructions)];
  const create = only(
    outer.filter(
      (ix) =>
        ix.programId === SYSTEM &&
        ix.parsed?.type === 'createAccount' &&
        ix.parsed.info.newAccount === genesis.mint,
    ),
    'Missing fresh mint account',
  );
  check(
    create.parsed.info.owner === SPL_TOKEN && Number(create.parsed.info.space) === 82,
    'Invalid mint owner or size',
  );
  const token = all.filter((ix) => ix.programId === SPL_TOKEN);
  check(
    token.every((ix) => ix.parsed?.type && ix.parsed?.info),
    'Unknown token instructions',
  );
  const init = only(
    token.filter(
      (ix) =>
        ['initializeMint', 'initializeMint2'].includes(ix.parsed.type) &&
        ix.parsed.info.mint === genesis.mint,
    ),
    'Missing mint initialization',
  ).parsed.info;
  check(
    init.decimals === genesis.decimals && init.freezeAuthority == null,
    'Mint parameters differ from genesis',
  );
  const issued = only(
    token.filter((ix) => ix.parsed.type === 'mintToChecked' && ix.parsed.info.mint === genesis.mint),
    'Expected one checked issuance',
  ).parsed.info;
  check(
    issued.tokenAmount.amount === genesis.solanaAllocation &&
      issued.tokenAmount.decimals === genesis.decimals,
    'Incorrect Solana allocation',
  );
  const revoke = only(
    token.filter(
      (ix) =>
        ix.parsed.type === 'setAuthority' &&
        (ix.parsed.info.mint ?? ix.parsed.info.account) === genesis.mint &&
        ix.parsed.info.authorityType === 'mintTokens',
    ),
    'Missing mint-authority revocation',
  ).parsed.info;
  check(!(revoke.mint && revoke.account && revoke.mint !== revoke.account), 'Conflicting authority target');
  check(Object.hasOwn(revoke, 'newAuthority') && revoke.newAuthority === null, 'Mint authority still active');
  check(
    !token.some(
      (ix) =>
        ['mintTo', 'burn', 'burnChecked'].includes(ix.parsed.type) && ix.parsed.info.mint === genesis.mint,
    ),
    'Unexpected issuance or burn in genesis',
  );
}

export function validateBurnTransaction(claim, evidence, decimals) {
  const outer = successfulTx(claim.burnTx, evidence);
  memoMatches(outer, FORMAT + ' claim ' + claim.mint + ' ' + keyFingerprint(claim.owner));
  const burn = only(
    outer.filter((ix) => ix.programId === SPL_TOKEN && ix.parsed?.type === 'burnChecked'),
    'Expected one checked token burn',
  ).parsed.info;
  check(
    burn.mint === claim.mint && (decimals === undefined || burn.tokenAmount.decimals === decimals),
    'Burn mint or decimals mismatch',
  );
  const all = [...outer, ...evidence.meta.innerInstructions.flatMap((group) => group.instructions)];
  check(
    all.filter((ix) => ix.programId === SPL_TOKEN && ['burn', 'burnChecked'].includes(ix.parsed?.type))
      .length === 1,
    'Ambiguous burns',
  );
  check(quantity(burn.tokenAmount.amount) > 0n, 'Empty burn');
  return burn.tokenAmount.amount;
}

export class Ledger {
  #assets = new Map();
  #bitcoin;
  #solana;
  constructor({ bitcoinGenesis, solanaGenesis }) {
    this.#bitcoin = bitcoinGenesis;
    this.#solana = solanaGenesis;
  }
  apply(event, evidence) {
    validateShape(event);
    const state = this.#assets.get(event.mint);
    if (event.op !== 'claim')
      check(
        event.bitcoinGenesis === this.#bitcoin && event.solanaGenesis === this.#solana,
        'Wrong network pair',
      );
    if (event.op === 'genesis') {
      check(!state, 'Asset already registered');
      validateGenesisTransaction(event, evidence);
      const initial = quantity(event.cap) - quantity(event.solanaAllocation);
      this.#assets.set(event.mint, {
        genesis: { ...event },
        balances: new Map([[event.owner, initial]]),
        nonces: new Map(),
        claims: new Set(),
        claimed: 0n,
      });
      return;
    }
    check(state, 'Unknown asset');
    const balance = (owner) => state.balances.get(owner) ?? 0n;
    if (event.op === 'claim') {
      check(!state.claims.has(event.burnTx), 'Burn already claimed');
      const amount = quantity(validateBurnTransaction(event, evidence, state.genesis.decimals));
      check(state.claimed + amount <= quantity(state.genesis.solanaAllocation), 'Allocation exceeded');
      state.balances.set(event.owner, balance(event.owner) + amount);
      state.claimed += amount;
      state.claims.add(event.burnTx);
      return;
    }
    const nonce = state.nonces.get(event.owner) ?? 0n;
    check(quantity(event.nonce) === nonce, 'Incorrect transfer nonce');
    const amount = quantity(event.amount);
    check(balance(event.owner) >= amount, 'Insufficient balance');
    check(
      verifyMlDsa44(publicKey(event.owner), transferBytes(event), Buffer.from(event.signature, 'base64')),
      'Invalid transfer signature',
    );
    state.balances.set(event.owner, balance(event.owner) - amount);
    state.balances.set(event.to, balance(event.to) + amount);
    state.nonces.set(event.owner, nonce + 1n);
  }
  mints() {
    return [...this.#assets.keys()];
  }
  snapshot(mint) {
    const state = this.#assets.get(mint);
    check(state, 'Unknown asset');
    const { name, symbol, cap, decimals, solanaAllocation } = state.genesis;
    const balances = [...state.balances.entries()]
      .map(([owner, amount]) => ({
        owner,
        fingerprint: keyFingerprint(owner),
        amount: String(amount),
        nonce: String(state.nonces.get(owner) ?? 0n),
      }))
      .sort((a, b) => (a.fingerprint < b.fingerprint ? -1 : a.fingerprint > b.fingerprint ? 1 : 0));
    const bitcoinTotal = String(balances.reduce((sum, item) => sum + BigInt(item.amount), 0n));
    return {
      mint,
      name,
      symbol,
      cap,
      decimals,
      solanaAllocation,
      bitcoinTotal,
      solanaAllocationLessClaims: String(BigInt(solanaAllocation) - state.claimed),
      balances,
      claims: [...state.claims],
    };
  }
}
