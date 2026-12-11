import { Block, Transaction as BitcoinTransaction, script, opcodes } from 'bitcoinjs-lib';
import { SystemProgram, SystemInstruction, Transaction } from '@solana/web3.js';
import {
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  decodeInstruction,
  TokenInstruction,
} from '@solana/spl-token';
import bs58 from 'bs58';
import { Ledger, canonical, MEMO } from '../protocol/index.mjs';
import { Buffer } from 'buffer';
import { sha256Hex } from './crypto-browser.mjs';

function assert(ok, text) {
  if (!ok) throw Error(text);
}

// Decode the restricted set of instructions issued by the Kilnmark example runner.
// Ledger checks genesis/claim semantics against these signed bytes.
function parseInstruction(ix) {
  const programId = ix.programId.toBase58();
  if (programId === MEMO) return { programId, parsed: Buffer.from(ix.data).toString('utf8') };
  if (ix.programId.equals(SystemProgram.programId)) {
    const data = SystemInstruction.decodeCreateAccount(ix);
    return {
      programId,
      parsed: {
        type: 'createAccount',
        info: {
          newAccount: data.newAccountPubkey.toBase58(),
          owner: data.programId.toBase58(),
          space: data.space,
        },
      },
    };
  }
  if (ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)) {
    assert(ix.data.length === 0, 'Unexpected associated-account operation');
    return { programId };
  }
  assert(ix.programId.equals(TOKEN_PROGRAM_ID), 'Unrecognized program in fixture');
  const { data, keys } = decodeInstruction(ix);
  const mint = keys.mint?.pubkey.toBase58();
  let type, info;
  switch (data.instruction) {
    case TokenInstruction.InitializeMint2:
      type = 'initializeMint2';
      info = { mint, decimals: data.decimals, freezeAuthority: data.freezeAuthority?.toBase58() ?? null };
      break;
    case TokenInstruction.SetAuthority:
      assert(data.authorityType === 0, 'Unexpected authority operation');
      type = 'setAuthority';
      info = {
        account: keys.account.pubkey.toBase58(),
        authorityType: 'mintTokens',
        newAuthority: data.newAuthority?.toBase58() ?? null,
      };
      break;
    case TokenInstruction.MintToChecked:
    case TokenInstruction.BurnChecked:
    case TokenInstruction.TransferChecked:
      type = {
        [TokenInstruction.MintToChecked]: 'mintToChecked',
        [TokenInstruction.BurnChecked]: 'burnChecked',
        [TokenInstruction.TransferChecked]: 'transferChecked',
      }[data.instruction];
      info = { mint, tokenAmount: { amount: String(data.amount), decimals: data.decimals } };
      break;
    default:
      throw Error('Unsupported token operation in fixture');
  }
  return { programId, parsed: { type, info } };
}

function readSolana(record) {
  const tx = Transaction.from(Buffer.from(record.rawBase64, 'base64'));
  assert(
    tx.verifySignatures() && bs58.encode(tx.signature) === record.id,
    'Solana transaction signature mismatch',
  );
  assert(
    record.transaction?.meta?.err === null && record.transaction?.transaction?.signatures[0] === record.id,
    'Invalid saved execution receipt',
  );
  return {
    meta: { err: null, innerInstructions: [] },
    transaction: {
      signatures: [record.id],
      message: { instructions: tx.instructions.map(parseInstruction) },
    },
  };
}

function readBitcoin(record) {
  const tx = BitcoinTransaction.fromHex(record.rawHex);
  const block = Block.fromHex(record.blockHex);
  assert(tx.getId() === record.id && record.inscription === record.id + 'i0', 'Inscription ID mismatch');
  assert(
    block.getId() === record.blockHash &&
      block.bits === 0x207fffff &&
      block.checkProofOfWork() &&
      block.checkTxRoots(),
    'Bitcoin block or witness commitment mismatch',
  );
  assert(block.transactions[record.index]?.toHex() === tx.toHex(), 'Reveal absent from specified block');
  const bodies = [];
  for (const input of tx.ins) {
    if (input.witness.length < 2) continue;
    const pieces = script.decompile(input.witness.at(-2)) ?? [];
    for (let i = 0; i + 5 < pieces.length; i++) {
      if (
        pieces[i] !== opcodes.OP_0 ||
        pieces[i + 1] !== opcodes.OP_IF ||
        !(pieces[i + 2] instanceof Uint8Array) ||
        Buffer.from(pieces[i + 2]).toString() !== 'ord'
      )
        continue;
      let cursor = i + 3,
        contentType;
      while (
        cursor < pieces.length &&
        pieces[cursor] !== opcodes.OP_0 &&
        pieces[cursor] !== opcodes.OP_ENDIF
      ) {
        const tag = pieces[cursor++],
          value = pieces[cursor++];
        if (tag === opcodes.OP_1 || (tag instanceof Uint8Array && Buffer.from(tag).equals(Buffer.from([1]))))
          contentType = Buffer.from(value).toString();
      }
      assert(
        contentType === 'application/json' && pieces[cursor++] === opcodes.OP_0,
        'Unsupported inscription envelope',
      );
      const chunks = [];
      while (pieces[cursor] instanceof Uint8Array) chunks.push(pieces[cursor++]);
      assert(pieces[cursor] === opcodes.OP_ENDIF, 'Incomplete inscription body');
      bodies.push(JSON.parse(Buffer.concat(chunks).toString()));
    }
  }
  assert(
    bodies.length === 1 && canonical(bodies[0]) === canonical(record.event),
    'Inscribed data differs from the archived event',
  );
  return bodies[0];
}

export function verifyRecords(summary, records) {
  const checks = [];
  const pass = (label) => checks.push({ label, passed: true });
  try {
    assert(
      summary.standard === 'kilnmark/0.1' &&
        records.length > 0 &&
        records.length === summary.transactions.length,
      'Unknown evidence format',
    );
    const solana = new Map(),
      bitcoin = [];
    for (let i = 0; i < records.length; i++) {
      const record = records[i];
      assert(
        record.id === summary.transactions[i].id && record.chain === summary.transactions[i].chain,
        'Evidence index mismatch',
      );
      if (record.chain === 'solana') {
        assert(
          record.network === 'localnet' &&
            record.genesisHash === summary.genesis.solana &&
            !solana.has(record.id),
          'Unexpected Solana network or duplicate',
        );
        solana.set(record.id, readSolana(record));
      } else {
        assert(record.chain === 'bitcoin' && record.network === 'regtest', 'Unexpected Bitcoin network');
        bitcoin.push({ record, event: readBitcoin(record) });
      }
    }
    pass('Solana transaction signatures and signed instructions');
    pass('Bitcoin reveal transactions, witness roots and block work');
    const ledger = new Ledger({
      bitcoinGenesis: summary.genesis.bitcoin,
      solanaGenesis: summary.genesis.solana,
    });
    assert(
      bitcoin[0]?.event.op === 'genesis' && bitcoin[0].record.inscription === summary.genesisInscription,
      'Missing genesis inscription',
    );
    for (const [i, { record, event }] of bitcoin.entries()) {
      const previous = bitcoin[i - 1]?.record;
      assert(
        !previous ||
          record.height > previous.height ||
          (record.height === previous.height && record.index > previous.index),
        'Incorrect archive order',
      );
      ledger.apply(event, solana.get(event.launchTx ?? event.burnTx));
    }
    const snapshot = ledger.snapshot(summary.mint);
    assert(canonical(snapshot) === canonical(summary.snapshot), 'Archive ledger disagrees with snapshot');
    assert(
      snapshot.name === summary.name &&
        snapshot.symbol === summary.symbol &&
        snapshot.cap === String(summary.supply.total) &&
        snapshot.bitcoinTotal === String(summary.supply.bitcoin) &&
        snapshot.solanaAllocationLessClaims === String(summary.supply.solana),
      'Supply or asset metadata mismatch',
    );
    pass('Genesis mint commitment and fixed supply allocation');
    if (bitcoin.some(({ event }) => event.op === 'claim'))
      pass('Destination-bound Solana burn and single Bitcoin credit');
    if (bitcoin.some(({ event }) => event.op === 'transfer'))
      pass('ML-DSA-44 holder signature and transfer nonce');
    pass('Reconstructed balances match the published totals');
    return { ok: true, checks };
  } catch (error) {
    return { ok: false, checks: [...checks, { label: error.message, passed: false }] };
  }
}

export function verifyCheckpoint(archiveBytes, anchor, records) {
  const digest = sha256Hex(archiveBytes);
  const memo = 'kilnmark/0.1 checkpoint sha256(replay.json)=' + digest;
  const wire = Transaction.from(Buffer.from(anchor.rawBase64, 'base64'));
  assert(
    wire.verifySignatures() && bs58.encode(wire.signature) === anchor.signature,
    'Devnet memo signature mismatch',
  );
  assert(
    anchor.signature ===
      '5Kned4YRWZVQaeysEcoppkajEghHgq7TprP71AByh9XBgqeduqijgnCQcAhtrdjjtUxLxQrGV4XF4YPVXXv9ACNm' &&
      anchor.genesisHash === 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
    'Unknown reference checkpoint',
  );
  assert(
    wire.instructions.length === 1 &&
      wire.instructions[0].programId.toBase58() === MEMO &&
      Buffer.from(wire.instructions[0].data).toString() === memo &&
      anchor.sha256 === digest,
    'Archive digest differs from public memo',
  );
  const replay = JSON.parse(Buffer.from(archiveBytes).toString());
  const bitcoin = records.filter((r) => r.chain === 'bitcoin');
  assert(
    replay.events.length === bitcoin.length &&
      replay.events.every(
        ({ event, height, index, inscription }, i) =>
          canonical(event) === canonical(bitcoin[i].event) &&
          height === bitcoin[i].height &&
          index === bitcoin[i].index &&
          inscription === bitcoin[i].inscription,
      ),
    'Signed archive does not describe these inscriptions',
  );
  return { label: 'Replay digest matches the signed public devnet checkpoint', passed: true };
}

export async function verifyExample(summaryUrl, onProgress = () => {}) {
  const url = new URL(summaryUrl, location.href);
  async function load(path) {
    const response = await fetch(path, { cache: 'no-cache' });
    if (!response.ok) throw Error('Could not read the evidence (' + response.status + ').');
    return response.json();
  }
  onProgress('Reading the issue manifest…');
  const summary = await load(url);
  const count = summary.transactions.length;
  let received = 0;
  onProgress(`Reading transaction records · 0 of ${count}`);
  const records = await Promise.all(
    summary.transactions.map(async (tx) => {
      if (!/^[\w-]+\.json$/.test(tx.file)) throw Error('Invalid evidence filename');
      const record = await load(new URL(tx.file, url));
      onProgress(`Reading transaction records · ${++received} of ${count}`);
      return record;
    }),
  );
  onProgress('Checking chain signatures and replaying balances…');
  const result = verifyRecords(summary, records);
  if (result.ok && url.pathname.endsWith('/evidence/summary.json')) {
    try {
      onProgress('Comparing the replay digest with the devnet checkpoint…');
      const archiveResponse = await fetch(new URL('replay.json', url), { cache: 'no-cache' });
      if (!archiveResponse.ok) throw Error('Missing replay archive.');
      result.checks.push(
        verifyCheckpoint(
          new Uint8Array(await archiveResponse.arrayBuffer()),
          await load(new URL('devnet-anchor.json', url)),
          records,
        ),
      );
    } catch (e) {
      return { ok: false, checks: [...result.checks, { label: e.message, passed: false }] };
    }
  }
  return result;
}
