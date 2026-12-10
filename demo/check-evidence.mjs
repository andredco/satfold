// Verify the generator's complete public fixture offline. Run protocol/cli.mjs scan
// against independently operated nodes for chain membership and Solana finality.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { checkAnchor } from './check-anchor.mjs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Block } from 'bitcoinjs-lib';
import { Transaction } from '@solana/web3.js';
import {
  decodeBurnCheckedInstruction,
  decodeInitializeMint2Instruction,
  decodeMintToCheckedInstruction,
  decodeSetAuthorityInstruction,
  decodeTransferCheckedInstruction,
  AuthorityType,
} from '@solana/spl-token';
import bs58 from 'bs58';
import { Ledger, MEMO, canonical, keyFingerprint, genesisCommitment } from '../protocol/index.mjs';

const dir = resolve(process.argv[2] || 'public/evidence');
async function read(name) {
  assert(/^[a-z0-9-]+\.json$/.test(name));
  return JSON.parse(await readFile(join(dir, name), 'utf8'));
}
const summary = await read('summary.json');
const pair = summary.genesis;
const ledger = new Ledger({ bitcoinGenesis: pair.bitcoin, solanaGenesis: pair.solana });
const sol = new Map(),
  events = [];
let priorHeight = -1,
  priorIndex = -1;
for (const entry of summary.transactions) {
  const record = await read(entry.file);
  assert.equal(entry.id, record.id);
  if (record.chain === 'solana') {
    assert.equal(record.network, 'localnet');
    assert.equal(record.genesisHash, pair.solana);
    const tx = Transaction.from(Buffer.from(record.rawBase64, 'base64'));
    assert(tx.verifySignatures());
    assert.equal(bs58.encode(tx.signature), record.id);
    assert.equal(record.transaction.transaction.signatures[0], record.id);
    assert.equal(record.transaction.slot, record.slot);
    assert.equal(record.transaction.meta.err, null);
    sol.set(record.id, { record, tx });
    if (
      record.transaction.transaction.message.instructions.some(
        (ix) => ix.parsed?.type === 'transferChecked'
      )
    ) {
      const ix = tx.instructions.at(-1);
      const transfer = decodeTransferCheckedInstruction(ix);
      assert.equal(transfer.keys.mint.pubkey.toBase58(), summary.mint);
      assert(transfer.data.amount > 0n);
    }
  } else {
    assert.equal(record.chain, 'bitcoin');
    assert.equal(record.network, 'regtest');
    const block = Block.fromHex(record.blockHex);
    assert(block.checkProofOfWork());
    assert(block.hasWitnessCommit() && block.checkTxRoots(), 'Bitcoin block/witness roots mismatch');
    assert.equal(block.getId(), record.blockHash);
    const bitcoinTx = block.transactions[record.index];
    assert.equal(bitcoinTx.getId(), record.id);
    assert.equal(bitcoinTx.toHex(), record.rawHex);
    assert.equal(record.inscription, record.id + 'i0');
    assert(record.height > priorHeight || (record.height === priorHeight && record.index > priorIndex));
    priorHeight = record.height;
    priorIndex = record.index;
    const { inscriptions } = JSON.parse(
      execFileSync(process.env.ORD || 'ord', ['decode', '--compact'], {
        input: Buffer.from(record.rawHex, 'hex'),
      })
    );
    assert.equal(inscriptions.length, 1);
    assert.equal(inscriptions[0].content_type, 'application/json');
    const event = JSON.parse(Buffer.from(inscriptions[0].body, 'hex'));
    assert.deepEqual(event, record.event);
    assert.equal(event.mint, summary.mint);
    const referenced =
      event.op === 'genesis'
        ? sol.get(event.launchTx)
        : event.op === 'claim'
          ? sol.get(event.burnTx)
          : null;
    if (event.op === 'genesis' || event.op === 'claim') {
      assert(referenced, 'Missing signed Solana transaction');
      const tx = referenced.tx;
      const memos = tx.instructions.filter((ix) => ix.programId.toBase58() === MEMO);
      assert.equal(memos.length, 1);
      if (event.op === 'genesis') {
        assert.equal(tx.instructions.length, 6);
        assert.equal(memos[0].data.toString(), 'kilnmark/0.1 genesis ' + genesisCommitment(event));
        const init = decodeInitializeMint2Instruction(tx.instructions[1]);
        assert.equal(init.keys.mint.pubkey.toBase58(), event.mint);
        assert.equal(init.data.decimals, event.decimals);
        assert.equal(init.data.freezeAuthority, null);
        const issue = decodeMintToCheckedInstruction(tx.instructions[3]);
        assert.equal(issue.keys.mint.pubkey.toBase58(), event.mint);
        assert.equal(issue.data.amount, BigInt(event.solanaAllocation));
        const revoke = decodeSetAuthorityInstruction(tx.instructions[4]);
        assert.equal(revoke.keys.account.pubkey.toBase58(), event.mint);
        assert.equal(revoke.data.authorityType, AuthorityType.MintTokens);
        assert.equal(revoke.data.newAuthority, null);
      } else {
        assert.equal(tx.instructions.length, 2);
        assert.equal(
          memos[0].data.toString(),
          'kilnmark/0.1 claim ' + event.mint + ' ' + keyFingerprint(event.owner)
        );
        const burn = decodeBurnCheckedInstruction(tx.instructions[0]);
        assert.equal(burn.keys.mint.pubkey.toBase58(), event.mint);
        const parsed = referenced.record.transaction.transaction.message.instructions.find(
          (ix) => ix.parsed?.type === 'burnChecked'
        );
        assert.equal(burn.data.amount, BigInt(parsed.parsed.info.tokenAmount.amount));
        assert.equal(burn.data.decimals, parsed.parsed.info.tokenAmount.decimals);
      }
    }
    const evidence = referenced?.record.transaction;
    ledger.apply(event, evidence);
    events.push({
      event,
      ...(evidence ? { tx: evidence } : {}),
      height: record.height,
      index: record.index,
      inscription: record.inscription,
    });
  }
}
const replay = await read('replay.json');
assert.equal(
  canonical(replay),
  canonical({ bitcoinGenesis: pair.bitcoin, solanaGenesis: pair.solana, events })
);
const snapshot = ledger.snapshot(summary.mint);
assert.deepEqual(snapshot, summary.snapshot);
assert.equal(BigInt(summary.supply.total), BigInt(snapshot.cap));
assert.equal(BigInt(summary.supply.bitcoin), BigInt(snapshot.bitcoinTotal));
assert.equal(BigInt(summary.supply.solana), BigInt(snapshot.solanaAllocationLessClaims));
for (const record of events.filter(({ event }) => event.op === 'claim' || event.op === 'transfer'))
  assert.throws(() => ledger.apply(record.event, record.tx));
console.log(
  'Verified',
  summary.transactions.length,
  'raw test-network transactions, inscription witness commitments, original Solana signatures and protocol state.'
);
console.log(
  'Bitcoin units:',
  snapshot.bitcoinTotal,
  '/ Solana allocation less claims:',
  snapshot.solanaAllocationLessClaims
);
console.log('Finality and canonical chain selection require the trusted live node scan.');
if (process.argv.includes('--devnet')) await checkAnchor(dir);
