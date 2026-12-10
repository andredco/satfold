// Public test-network holder settlement. A browser signs only after the holder reviews the source and destination.
import { Buffer } from 'buffer';
import {
  Block,
  Transaction as BitcoinTransaction,
  networks,
  opcodes as op,
  payments,
  script,
} from 'bitcoinjs-lib';
import { Connection, PublicKey, Transaction, TransactionInstruction } from '@solana/web3.js';
import { createBurnCheckedInstruction, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import bs58 from 'bs58';
import { FORMAT, MEMO, keyFingerprint, validateShape, validateBurnTransaction } from '../protocol/index.mjs';
import { getSignetStatus } from './signet.mjs';
import { verifyPublicGenesis } from './publish.mjs';
export { createOwnerKey } from './crypto-browser.mjs';

const BASE = 'https://mempool.space/signet/api';
const DEVNET = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const STORE = 'kilnmark:holder-burn:v1';
const ensure = (ok, text) => {
  if (!ok) throw Error(text);
};
const hex = (bytes) => Buffer.from(bytes).toString('hex');

export function rawUnits(input, decimals) {
  ensure(
    typeof input === 'string' &&
      /^(0|[1-9]\d{0,19})(\.\d+)?$/.test(input) &&
      Number.isInteger(decimals) &&
      decimals >= 0 &&
      decimals <= 9,
    'Enter a positive token amount.',
  );
  const [whole, part = ''] = input.split('.');
  ensure(part.length <= decimals, 'This amount has too many decimal places for the token.');
  const amount = BigInt(whole + part.padEnd(decimals, '0'));
  ensure(amount > 0n && amount <= 18446744073709551615n, 'Amount is outside the supported range.');
  return amount.toString();
}

async function get(path) {
  const result = await fetch(BASE + path, {
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(25000),
  });
  ensure(result.ok, 'Bitcoin Signet explorer returned HTTP ' + result.status + '.');
  return result;
}

async function devnet() {
  const conn = new Connection('https://api.devnet.solana.com', 'confirmed');
  ensure((await conn.getGenesisHash()) === DEVNET, 'The Solana RPC returned the wrong network.');
  return conn;
}

export function genesisFromWitness(tx, previous, expectedMint) {
  // The web flow supports a single-input reveal carrying the standard plain-JSON envelope.
  ensure(tx.ins.length === 1, 'Use a single-input Kilnmark genesis reveal.');
  const input = tx.ins[0];
  ensure(previous.getId() === hex(Buffer.from(input.hash).reverse()), 'Bitcoin parent transaction mismatch.');
  const witness = input.witness;
  ensure(
    witness.length >= 2 && witness.at(-1)[0] !== 0x50 && (witness.at(-1)[0] & 0xfe) === 0xc0,
    'Unsupported Taproot reveal witness.',
  );
  const derived = payments.p2tr({ witness, network: networks.testnet });
  ensure(
    previous.outs[input.index] && Buffer.compare(derived.output, previous.outs[input.index].script) === 0,
    'Inscription script does not match its funding output.',
  );
  const chunks = script.decompile(witness.at(-2)) ?? [];
  const bodies = [];
  for (let i = 0; i + 4 < chunks.length; i++) {
    if (
      chunks[i] !== op.OP_0 ||
      chunks[i + 1] !== op.OP_IF ||
      !(chunks[i + 2] instanceof Uint8Array) ||
      Buffer.from(chunks[i + 2]).toString() !== 'ord'
    )
      continue;
    ensure(
      chunks[i + 3] === op.OP_1 &&
        chunks[i + 4] instanceof Uint8Array &&
        Buffer.from(chunks[i + 4]).toString() === 'application/json' &&
        chunks[i + 5] === op.OP_0,
      'Expected a plain-JSON genesis inscription.',
    );
    let cursor = i + 6;
    const data = [];
    while (chunks[cursor] instanceof Uint8Array) data.push(chunks[cursor++]);
    const body = Buffer.concat(data);
    ensure(chunks[cursor] === op.OP_ENDIF && body.length <= 16384, 'Invalid inscription body.');
    bodies.push(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)));
  }
  ensure(bodies.length === 1 && bodies[0].op === 'genesis', 'Expected exactly one genesis inscription.');
  validateShape(bodies[0]);
  ensure(
    expectedMint === undefined || bodies[0].mint === expectedMint,
    'Genesis inscription does not register the entered token mint.',
  );
  return bodies[0];
}

export async function verifyAsset(inscription, mint) {
  ensure(/^[0-9a-f]{64}i0$/.test(inscription ?? ''), 'Enter a Bitcoin Signet inscription ID ending in i0.');
  ensure(
    mint === undefined || (typeof mint === 'string' && new PublicKey(mint).toBase58() === mint),
    'Enter the SPL mint address.',
  );
  const id = inscription.slice(0, 64);
  const status = await getSignetStatus(id);
  ensure(status.confirmations >= 6, 'The genesis inscription needs six Bitcoin Signet confirmations.');
  const bytes = await (await get('/block/' + status.blockHash + '/raw')).arrayBuffer();
  ensure(bytes.byteLength <= 4000000, 'Invalid Bitcoin block size.');
  const block = Block.fromBuffer(new Uint8Array(bytes));
  ensure(
    block.getId() === status.blockHash && block.checkProofOfWork() && block.checkTxRoots(),
    'Bitcoin block or witness commitment mismatch.',
  );
  const tx = block.transactions.find((t) => t.getId() === id);
  ensure(tx?.ins.length === 1, 'Single-input genesis reveal was not found in the confirmed block.');
  const parentId = hex(Buffer.from(tx.ins[0].hash).reverse());
  const parent = BitcoinTransaction.fromHex((await (await get('/tx/' + parentId + '/hex')).text()).trim());
  const genesis = genesisFromWitness(tx, parent, mint);
  await verifyPublicGenesis(genesis);
  return { genesis, inscription, confirmations: status.confirmations, blockHash: status.blockHash };
}

export async function readPublicIssue(inscriptionId) {
  return (await verifyAsset(inscriptionId)).genesis;
}

export async function verifyPublicClaim(genesis, claim) {
  validateShape(claim);
  ensure(claim.op === 'claim' && claim.mint === genesis.mint, 'Settlement claim does not match this asset.');
  const conn = await devnet();
  const tx = await conn.getParsedTransaction(claim.burnTx, {
    commitment: 'finalized',
    maxSupportedTransactionVersion: 0,
  });
  ensure(tx, 'The burn has not finalized on Solana devnet.');
  return validateBurnTransaction(claim, JSON.parse(JSON.stringify(tx)), genesis.decimals);
}

export async function verifyClaimContext(claim, genesisInscription) {
  const { genesis } = await verifyAsset(genesisInscription, claim.mint);
  const amount = await verifyPublicClaim(genesis, claim);
  return { claim, genesisInscription, assetGenesis: genesis, amount, finalized: true };
}

export async function listSources(wallet, asset) {
  ensure(wallet?.connect && wallet?.signTransaction, 'Connect a Solana wallet with devnet signing support.');
  const { publicKey } = await wallet.connect(),
    owner = new PublicKey(publicKey.toBytes()),
    conn = await devnet();
  const { value } = await conn.getParsedTokenAccountsByOwner(
    owner,
    { mint: new PublicKey(asset.genesis.mint) },
    'finalized',
  );
  return {
    holder: owner.toBase58(),
    accounts: value
      .filter(
        ({ account }) =>
          account.owner.equals(TOKEN_PROGRAM_ID) &&
          account.data.parsed.info.state === 'initialized' &&
          BigInt(account.data.parsed.info.tokenAmount.amount) > 0n,
      )
      .map(({ pubkey, account }) => ({
        address: pubkey.toBase58(),
        amount: account.data.parsed.info.tokenAmount.amount,
        display: account.data.parsed.info.tokenAmount.uiAmountString,
      })),
  };
}

export function makeBurnTransaction({ payer, mint, source, owner, amount, decimals, blockhash }) {
  return new Transaction({ feePayer: payer, recentBlockhash: blockhash }).add(
    createBurnCheckedInstruction(source, mint, payer, BigInt(amount), decimals),
    new TransactionInstruction({
      programId: new PublicKey(MEMO),
      keys: [{ pubkey: payer, isSigner: true, isWritable: false }],
      data: Buffer.from(FORMAT + ' claim ' + mint.toBase58() + ' ' + keyFingerprint(owner)),
    }),
  );
}

export function loadSettlement() {
  const stored = localStorage.getItem(STORE);
  return stored ? JSON.parse(stored) : null;
}

export async function resumeSettlement() {
  const saved = loadSettlement();
  ensure(saved, 'No signed settlement was found in this browser.');
  const asset = await verifyAsset(saved.genesisInscription, saved.claim.mint);
  const conn = await devnet();
  validateShape(saved.claim);
  let finalized = await conn.getParsedTransaction(saved.claim.burnTx, {
    commitment: 'finalized',
    maxSupportedTransactionVersion: 0,
  });
  if (!finalized) {
    const tx = Transaction.from(Buffer.from(saved.wire, 'base64'));
    ensure(
      tx.verifySignatures() &&
        bs58.encode(tx.signature) === saved.claim.burnTx &&
        tx.recentBlockhash === saved.blockhash,
      'Stored signed burn is inconsistent.',
    );
    const expected = makeBurnTransaction({
      payer: new PublicKey(saved.holder),
      mint: new PublicKey(saved.claim.mint),
      source: new PublicKey(saved.source),
      owner: saved.claim.owner,
      amount: saved.amount,
      decimals: asset.genesis.decimals,
      blockhash: saved.blockhash,
    });
    ensure(
      Buffer.from(expected.serializeMessage()).equals(tx.serializeMessage()),
      'Stored burn instructions differ from the reviewed settlement.',
    );
    const status = (await conn.getSignatureStatuses([saved.claim.burnTx], { searchTransactionHistory: true }))
      .value[0];
    if (status?.err || (!status && (await conn.getBlockHeight('finalized')) > saved.lastValidBlockHeight)) {
      saved.state = 'expired-or-failed';
      localStorage.setItem(STORE, JSON.stringify(saved));
      throw Error('The signed burn failed or expired. Start a fresh settlement.');
    }
    if (!status) await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 3 });
    await conn.confirmTransaction(
      {
        signature: saved.claim.burnTx,
        blockhash: saved.blockhash,
        lastValidBlockHeight: saved.lastValidBlockHeight,
      },
      'finalized',
    );
    finalized = await conn.getParsedTransaction(saved.claim.burnTx, {
      commitment: 'finalized',
      maxSupportedTransactionVersion: 0,
    });
  }
  const amount = validateBurnTransaction(
    saved.claim,
    JSON.parse(JSON.stringify(finalized)),
    asset.genesis.decimals,
  );
  ensure(amount === saved.amount, 'Finalized burn amount differs from the checkpoint.');
  saved.state = 'finalized';
  localStorage.setItem(STORE, JSON.stringify(saved));
  return {
    claim: saved.claim,
    assetGenesis: asset.genesis,
    genesisInscription: saved.genesisInscription,
    amount,
    finalized: true,
  };
}

export async function settle(wallet, { asset, holder, source, owner, amount, backupAcknowledged }) {
  ensure(backupAcknowledged === true, 'Back up the post-quantum owner key before signing.');
  ensure(
    !loadSettlement() || loadSettlement().state !== 'signed',
    'Resume the pending settlement before creating another burn.',
  );
  const verified = await verifyAsset(asset.inscription, asset.genesis.mint);
  const { holder: connected, accounts } = await listSources(wallet, verified);
  const account = accounts.find((a) => a.address === source);
  ensure(
    connected === holder && account && /^[1-9]\d*$/.test(amount) && BigInt(amount) <= BigInt(account.amount),
    'Wallet, token account, or available balance changed. Refresh your accounts.',
  );
  keyFingerprint(owner);
  const conn = await devnet(),
    block = await conn.getLatestBlockhash('finalized'),
    payer = new PublicKey(holder);
  const tx = makeBurnTransaction({
    payer,
    source: new PublicKey(source),
    mint: new PublicKey(verified.genesis.mint),
    owner,
    amount,
    decimals: verified.genesis.decimals,
    blockhash: block.blockhash,
  });
  const intended = Buffer.from(tx.serializeMessage()),
    signed = await wallet.signTransaction(tx);
  ensure(
    signed.verifySignatures() && Buffer.from(signed.serializeMessage()).equals(intended),
    'Wallet returned a different transaction.',
  );
  const signature = bs58.encode(signed.signature);
  const checkpoint = {
    state: 'signed',
    genesisInscription: verified.inscription,
    holder,
    source,
    amount,
    claim: { protocol: FORMAT, op: 'claim', mint: verified.genesis.mint, burnTx: signature, owner },
    wire: Buffer.from(signed.serialize()).toString('base64'),
    ...block,
  };
  ensure(loadSettlement()?.state !== 'signed', 'Another signed settlement is pending in this browser.');
  localStorage.setItem(STORE, JSON.stringify(checkpoint));
  return resumeSettlement();
}
