import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import {
  Ledger,
  FORMAT,
  SPL_TOKEN,
  MEMO,
  genesisCommitment,
  keyFingerprint,
  transferBytes,
} from './index.mjs';

function identity() {
  const { privateKey, publicKey } = generateKeyPairSync('ml-dsa-44');
  return { privateKey, owner: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
}
const a = identity();
const b = identity();
const mint = '1'.repeat(32);
const genesisTx = '1'.repeat(64);
const burnTx = '1'.repeat(63) + '2';
const network = { bitcoinGenesis: 'a'.repeat(64), solanaGenesis: '1'.repeat(32) };
const genesis = {
  protocol: FORMAT,
  op: 'genesis',
  ...network,
  mint,
  name: 'Fixture',
  symbol: 'KILN',
  decimals: 0,
  cap: '1000000',
  solanaAllocation: '750000',
  owner: a.owner,
  launchTx: genesisTx,
};
const claim = { protocol: FORMAT, op: 'claim', mint, burnTx, owner: b.owner };
const parseTx = (id, instructions) => ({
  meta: { err: null, innerInstructions: [] },
  transaction: { signatures: [id], message: { instructions } },
});
const instruction = (type, info, programId = SPL_TOKEN) => ({ programId, parsed: { type, info } });
function genesisEvidence() {
  return parseTx(genesisTx, [
    instruction('createAccount', { newAccount: mint, owner: SPL_TOKEN, space: 82 }, '1'.repeat(32)),
    instruction('initializeMint2', { mint, decimals: 0, freezeAuthority: null }),
    instruction('mintToChecked', { mint, tokenAmount: { amount: '750000', decimals: 0 } }),
    instruction('setAuthority', { mint, authorityType: 'mintTokens', newAuthority: null }),
    { programId: MEMO, parsed: FORMAT + ' genesis ' + genesisCommitment(genesis) },
  ]);
}
function burnEvidence() {
  return parseTx(burnTx, [
    instruction('burnChecked', { mint, tokenAmount: { amount: '10000', decimals: 0 } }),
    { programId: MEMO, parsed: FORMAT + ' claim ' + mint + ' ' + keyFingerprint(b.owner) },
  ]);
}
function makeLedger() {
  const ledger = new Ledger(network);
  ledger.apply(genesis, genesisEvidence());
  return ledger;
}
function move(nonce = '0', amount = '500', to = a.owner) {
  const event = { protocol: FORMAT, op: 'transfer', ...network, mint, nonce, amount, owner: b.owner, to };
  return { ...event, signature: sign(null, transferBytes(event), b.privateKey).toString('base64') };
}

test('genesis, claim, and two-owner transfer preserve the cap', () => {
  const ledger = makeLedger();
  assert.equal(ledger.snapshot(mint).bitcoinTotal, '250000');
  ledger.apply(claim, burnEvidence());
  ledger.apply(move());
  const result = ledger.snapshot(mint);
  assert.equal(result.bitcoinTotal, '260000');
  assert.equal(result.solanaAllocationLessClaims, '740000');
  assert.equal(result.balances.find((x) => x.owner === b.owner).amount, '9500');
  assert.equal(result.balances.find((x) => x.owner === b.owner).nonce, '1');
});

test('invalid signatures, stale nonces, reused burns, and cross-network transfers leave state unchanged', () => {
  const ledger = makeLedger();
  ledger.apply(claim, burnEvidence());
  const valid = move();
  ledger.apply(valid);
  const before = ledger.snapshot(mint);
  assert.throws(() => ledger.apply(claim, burnEvidence()), /already claimed/);
  assert.throws(() => ledger.apply(valid), /nonce/);
  assert.throws(() => ledger.apply({ ...move('1'), amount: '600' }), /signature/);
  assert.throws(() => ledger.apply({ ...move('1'), bitcoinGenesis: '0'.repeat(64) }), /network/);
  assert.throws(() => ledger.apply(move('1', '10001')), /balance/);
  assert.deepEqual(ledger.snapshot(mint), before);
});

test('each genesis needs its authentic mint commitment and irrevocable authority', () => {
  const ledger = new Ledger(network);
  assert.throws(() => ledger.apply({ ...genesis, cap: '1000001' }, genesisEvidence()), /commitment/);
  assert.throws(
    () => ledger.apply({ ...genesis, solanaAllocation: '750001' }, genesisEvidence()),
    /commitment/,
  );
  const bad = genesisEvidence();
  bad.transaction.message.instructions[3].parsed.info.newAuthority = mint;
  assert.throws(() => ledger.apply(genesis, bad), /authority/);
  const extra = genesisEvidence();
  extra.meta.innerInstructions = [{ instructions: [instruction('mintTo', { mint, amount: '1' })] }];
  assert.throws(() => ledger.apply(genesis, extra), /Unexpected issuance/);
  ledger.apply(genesis, genesisEvidence());
  assert.throws(() => ledger.apply(genesis, genesisEvidence()), /already registered/);
});

test('failed, counterfeit, mixed, and misdirected burns never credit balances', () => {
  const ledger = makeLedger();
  const bad = burnEvidence();
  bad.meta.err = { InstructionError: [0, 'Error'] };
  assert.throws(() => ledger.apply(claim, bad), /failed/);
  const counterfeit = burnEvidence();
  counterfeit.transaction.message.instructions[0].programId = 'Wrong111';
  assert.throws(() => ledger.apply(claim, counterfeit), /checked token burn/);
  const multi = burnEvidence();
  multi.meta.innerInstructions = [{ instructions: [instruction('burn', { mint })] }];
  assert.throws(() => ledger.apply(claim, multi), /Ambiguous/);
  assert.throws(() => ledger.apply({ ...claim, owner: a.owner }, burnEvidence()), /commitment/);
  assert.equal(ledger.snapshot(mint).bitcoinTotal, '250000');
});

test('canonical amount and owner encodings plus signed field boundaries are enforced', () => {
  const ledger = makeLedger();
  ledger.apply(claim, burnEvidence());
  for (const amount of ['0001', '1e3', '1.0', '18446744073709551616', 1, '-1'])
    assert.throws(() => ledger.apply({ ...move(), amount }));
  assert.throws(() => ledger.apply({ ...move(), arbitrary: true }), /fields/);
  assert.throws(() => ledger.apply({ ...move(), to: 'AQ==' }), /ML-DSA/);
  const self = move('0', '100', b.owner);
  ledger.apply(self);
  assert.equal(ledger.snapshot(mint).balances.find((row) => row.owner === b.owner).amount, '10000');
});
