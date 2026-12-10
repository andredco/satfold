import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from '@solana/web3.js';
import {
  AuthorityType,
  MINT_SIZE,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountInstruction,
  createBurnCheckedInstruction,
  createInitializeMint2Instruction,
  createMintToCheckedInstruction,
  createSetAuthorityInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
  getMint,
} from '@solana/spl-token';
import { genesisCommitment, keyFingerprint, transferBytes, Ledger } from '../protocol/index.mjs';
import { btc, mine, ordUrl, ordWallet, rpc, solanaUrl, state, waitFor } from './local.mjs';

const { values: args } = parseArgs({
  options: {
    request: { type: 'string' },
    out: { type: 'string' },
    base: { type: 'string', default: '/evidence' },
    journey: { type: 'boolean', default: false },
  },
  strict: true,
});
assert(
  args.request && args.out,
  'Usage: node demo/issue.mjs --request REQUEST.json --out EMPTY_DIR [--base /evidence] [--journey]'
);
assert(/^\/(?:[\w-]+\/)*[\w-]+$/.test(args.base), 'Invalid evidence URL prefix');
const request = JSON.parse(await readFile(args.request, 'utf8'));
const { name, symbol, totalSupply, bitcoinAllocation } = request;
assert(
  typeof name === 'string' &&
    name.trim() === name &&
    name.length >= 1 &&
    name.length <= 40 &&
    Buffer.byteLength(name) <= 64 &&
    !/[\x00-\x1f\x7f]/u.test(name),
  'Name must be 1–40 printable characters, up to 64 UTF-8 bytes'
);
assert(
  typeof symbol === 'string' && /^[A-Z][A-Z0-9]{0,9}$/.test(symbol),
  'Use 1–10 uppercase letters/digits for symbol'
);
for (const value of [totalSupply, bitcoinAllocation])
  assert(
    typeof value === 'string' &&
      /^(0|[1-9]\d*)$/.test(value) &&
      BigInt(value) <= BigInt(Number.MAX_SAFE_INTEGER),
    'Supply inputs must be exact whole-unit strings'
  );
const cap = BigInt(totalSupply),
  initialBtc = BigInt(bitcoinAllocation),
  initialSol = cap - initialBtc;
assert(
  cap > 0n && initialBtc >= 0n && initialSol > 0n,
  'Supply split requires a positive Solana allocation'
);
if (args.journey) assert(initialSol >= 25000n, 'Journey needs at least 25000 Solana units');

const destination = resolve(args.out);
await mkdir(dirname(destination), { recursive: true });
try {
  assert.equal((await readdir(destination)).length, 0, 'Output must be absent or empty');
} catch (e) {
  if (e.code !== 'ENOENT') throw e;
}
const work = await mkdtemp(join(dirname(destination), '.' + basename(destination) + '-'));
const records = [],
  events = [];
async function json(file, data) {
  await writeFile(join(work, file), JSON.stringify(data, null, 2) + '\n');
}
const pqPair = () => generateKeyPairSync('ml-dsa-44');
const spki = (pair) => pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
const issuer = Keypair.generate(),
  trader = Keypair.generate(),
  mint = Keypair.generate(),
  genesisOwner = pqPair(),
  holder = pqPair(),
  friend = pqPair();
const mintAddress = mint.publicKey.toBase58(),
  bitcoinGenesis = await btc('getblockhash', 0),
  solanaGenesis = await rpc('getGenesisHash');
assert.equal(JSON.parse(await btc('getblockchaininfo')).chain, 'regtest');
const connection = new Connection(solanaUrl, 'confirmed');
const keysDir = join(state, 'keys', mintAddress);
await mkdir(keysDir, { recursive: true, mode: 0o700 });
await writeFile(
  join(keysDir, 'solana.json'),
  JSON.stringify({ issuer: [...issuer.secretKey], trader: [...trader.secretKey] }),
  { mode: 0o600 }
);
for (const [label, pair] of Object.entries({ genesisOwner, holder, friend })) {
  await writeFile(
    join(keysDir, label + '.pem'),
    pair.privateKey.export({ type: 'pkcs8', format: 'pem' }),
    { mode: 0o600 }
  );
}
const memo = (text, signer) =>
  new TransactionInstruction({
    programId: new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),
    keys: [{ pubkey: signer, isSigner: true, isWritable: false }],
    data: Buffer.from(text),
  });
async function logRecord(file, record, label, description) {
  await json(file + '.json', record);
  records.push({
    label,
    description,
    chain: record.chain,
    network: record.network,
    id: record.id,
    href: args.base + '/' + file + '.json',
    file: file + '.json',
  });
}
async function solRecord(signature, slug, label, description) {
  const params = [
    signature,
    { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 0 },
  ];
  const transaction = await waitFor(() => rpc('getTransaction', params), 'finalized Solana transaction');
  assert.equal(transaction.meta.err, null);
  const raw = await rpc('getTransaction', [signature, { ...params[1], encoding: 'base64' }]);
  assert(Transaction.from(Buffer.from(raw.transaction[0], 'base64')).verifySignatures());
  await logRecord(
    slug,
    {
      id: signature,
      network: 'localnet',
      chain: 'solana',
      slot: transaction.slot,
      genesisHash: solanaGenesis,
      rawBase64: raw.transaction[0],
      transaction,
    },
    label,
    description
  );
  return transaction;
}
async function inscribe(event, slug, label, description, tx) {
  const bytes = Buffer.from(JSON.stringify(event));
  // ord broadcasts the UTF-8 bytes verbatim. Remove the temporary body before publishing the archive.
  const body = join(work, '.inscription.json');
  await writeFile(body, bytes, { mode: 0o600 });
  const { reveal, commit, inscriptions } = await ordWallet(
    'inscribe',
    '--fee-rate',
    '1',
    '--file',
    body
  );
  await rm(body);
  const inscription = inscriptions[0].id;
  assert.equal(inscription, reveal + 'i0');
  await mine(6);
  const response = await waitFor(async () => {
    const r = await fetch(ordUrl + '/content/' + inscription);
    return r.ok ? r : null;
  }, 'indexed inscription');
  assert(
    Buffer.from(await response.arrayBuffer()).equals(bytes),
    'Indexed inscription payload mismatch'
  );
  const raw = JSON.parse(await btc('getrawtransaction', reveal, true));
  const head = JSON.parse(await btc('getblockheader', raw.blockhash));
  const block = JSON.parse(await btc('getblock', raw.blockhash, 1));
  const blockHex = await btc('getblock', raw.blockhash, 0);
  const index = block.tx.indexOf(reveal);
  assert(index >= 0 && raw.confirmations >= 6);
  await logRecord(
    slug,
    {
      id: reveal,
      inscription,
      commit,
      chain: 'bitcoin',
      network: 'regtest',
      height: head.height,
      index,
      confirmations: raw.confirmations,
      blockHash: raw.blockhash,
      rawHex: raw.hex,
      blockHex,
      event,
    },
    label,
    description
  );
  events.push({ event, ...(tx ? { tx } : {}), height: head.height, index, inscription });
  return inscription;
}
try {
  await waitFor(async () => (await rpc('getHealth')) === 'ok', 'local validator');
  const faucet = await connection.requestAirdrop(issuer.publicKey, 1000000000);
  await connection.confirmTransaction(faucet, 'confirmed');
  const unboundGenesis = {
    protocol: 'kilnmark/0.1',
    op: 'genesis',
    solanaGenesis,
    bitcoinGenesis,
    mint: mintAddress,
    name,
    symbol,
    decimals: 0,
    cap: cap.toString(),
    solanaAllocation: initialSol.toString(),
    owner: spki(genesisOwner),
  };
  const issuerAta = getAssociatedTokenAddressSync(mint.publicKey, issuer.publicKey);
  const genesisTx = new Transaction().add(
    SystemProgram.createAccount({
      fromPubkey: issuer.publicKey,
      newAccountPubkey: mint.publicKey,
      lamports: await connection.getMinimumBalanceForRentExemption(MINT_SIZE),
      space: MINT_SIZE,
      programId: TOKEN_PROGRAM_ID,
    }),
    createInitializeMint2Instruction(mint.publicKey, 0, issuer.publicKey, null),
    createAssociatedTokenAccountInstruction(
      issuer.publicKey,
      issuerAta,
      issuer.publicKey,
      mint.publicKey
    ),
    createMintToCheckedInstruction(mint.publicKey, issuerAta, issuer.publicKey, initialSol, 0),
    createSetAuthorityInstruction(mint.publicKey, issuer.publicKey, AuthorityType.MintTokens, null),
    memo('kilnmark/0.1 genesis ' + genesisCommitment(unboundGenesis), issuer.publicKey)
  );
  const launchTx = await sendAndConfirmTransaction(connection, genesisTx, [issuer, mint], {
    commitment: 'confirmed',
  });
  const genesis = { ...unboundGenesis, launchTx };
  const launchProof = await solRecord(
    launchTx,
    '01-issue',
    'Issue capped supply',
    'Mint the Solana allocation and permanently revoke mint authority.'
  );
  const genesisID = await inscribe(
    genesis,
    '02-genesis',
    'Inscribe genesis',
    'Publish the asset rules and Bitcoin-side owner on Bitcoin regtest.',
    launchProof
  );
  if (args.journey) {
    const traderAta = getAssociatedTokenAddressSync(mint.publicKey, trader.publicKey);
    const pay = new Transaction().add(
      createAssociatedTokenAccountInstruction(
        issuer.publicKey,
        traderAta,
        trader.publicKey,
        mint.publicKey
      ),
      createTransferCheckedInstruction(issuerAta, mint.publicKey, traderAta, issuer.publicKey, 25000n, 0)
    );
    const moveTx = await sendAndConfirmTransaction(connection, pay, [issuer], {
      commitment: 'confirmed',
    });
    const burn = new Transaction().add(
      createBurnCheckedInstruction(traderAta, mint.publicKey, trader.publicKey, 10000n, 0),
      memo('kilnmark/0.1 claim ' + mintAddress + ' ' + keyFingerprint(spki(holder)), trader.publicKey)
    );
    burn.feePayer = issuer.publicKey;
    const burnTx = await sendAndConfirmTransaction(connection, burn, [issuer, trader], {
      commitment: 'confirmed',
    });
    await solRecord(
      moveTx,
      '03-transfer',
      'Transfer on Solana',
      'Send 25,000 units to a second local Solana wallet.'
    );
    const burnProof = await solRecord(
      burnTx,
      '04-burn',
      'Burn for Bitcoin',
      'Burn 10,000 units and bind the Bitcoin-side recipient key in the same transaction.'
    );
    await inscribe(
      { protocol: 'kilnmark/0.1', op: 'claim', mint: mintAddress, burnTx, owner: spki(holder) },
      '05-claim',
      'Settle on Bitcoin',
      'Credit 10,000 units to the post-quantum recipient key.',
      burnProof
    );
    const move = {
      protocol: 'kilnmark/0.1',
      op: 'transfer',
      mint: mintAddress,
      owner: spki(holder),
      to: spki(friend),
      amount: '500',
      nonce: '0',
      bitcoinGenesis,
      solanaGenesis,
    };
    move.signature = sign(null, transferBytes(move), holder.privateKey).toString('base64');
    await inscribe(
      move,
      '06-pq-transfer',
      'Post-quantum transfer',
      'Move 500 settled units to a new owner with an ML-DSA-44 signature.'
    );
  }
  const ledger = new Ledger({ solanaGenesis, bitcoinGenesis });
  for (const entry of events) ledger.apply(entry.event, entry.tx);
  const actualMint = await getMint(connection, mint.publicKey, 'finalized');
  const delta = args.journey ? 10000n : 0n;
  assert.equal(actualMint.mintAuthority, null);
  assert.equal(actualMint.freezeAuthority, null);
  assert.equal(actualMint.supply, initialSol - delta);
  const snapshot = ledger.snapshot(mintAddress);
  assert.equal(BigInt(snapshot.bitcoinTotal), initialBtc + delta);
  assert.equal(BigInt(snapshot.solanaAllocationLessClaims), initialSol - delta);
  if (args.journey) {
    assert.throws(() => ledger.apply(events[1].event, events[1].tx));
    assert.throws(() => ledger.apply(events[2].event));
    assert.throws(() => ledger.apply({ ...events[2].event, nonce: '1', amount: '501' }));
  }
  await json('replay.json', { bitcoinGenesis, solanaGenesis, events });
  const summary = {
    name,
    symbol,
    standard: 'kilnmark/0.1',
    networks: { bitcoin: 'Bitcoin regtest', solana: 'Solana local validator' },
    mint: mintAddress,
    genesisInscription: genesisID,
    genesis: { bitcoin: bitcoinGenesis, solana: solanaGenesis },
    supply: {
      total: Number(cap),
      bitcoin: Number(initialBtc + delta),
      solana: Number(initialSol - delta),
    },
    transactions: records,
    verifiedAt: new Date().toISOString(),
    snapshot,
    replay: args.base + '/replay.json',
  };
  await json('summary.json', summary);
  await chmod(work, 0o755);
  try {
    await rmdir(destination);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  await rename(work, destination);
  console.log(
    JSON.stringify({
      mint: mintAddress,
      genesisInscription: genesisID,
      summary: join(destination, 'summary.json'),
    })
  );
} catch (error) {
  await rm(work, { recursive: true, force: true });
  throw error;
}
