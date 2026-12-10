// Build a throwaway offline Solana issue, mine its exact signed inscription on an isolated Bitcoin regtest node,
// and export only public bytes. Usage: node scripts/genesis-vector.mjs output.json.
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:net';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Keypair, Transaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { createOwnerKey } from '../client/crypto-browser.mjs';
import { bank } from '../demo/launch-fixture.mjs';
import { buildLaunchTransaction } from '../mainnet/meteora.mjs';
import { signGenesisAuthorization } from '../mainnet/launch-attestation.mjs';
import { encodeLaunchInscription } from '../mainnet/profile.mjs';
import { signBitcoinOwnerReceipt } from '../mainnet/bitcoin-owner-receipt.mjs';
import { VECTOR_SCOPE, verifyGenesisVector } from '../mainnet/launch-vector.mjs';

const run = promisify(execFile);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function availablePort() {
  const server = createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
async function until(read) {
  const end = Date.now() + 45000;
  while (Date.now() < end) {
    if (await read().catch(() => false)) return;
    await delay(250);
  }
  throw Error('The isolated regtest service did not become ready.');
}
const destination = process.argv[2];
if (!destination) throw Error('Supply an output JSON path.');
const work = await mkdtemp(join(tmpdir(), 'satfold-genesis-')),
  rpcPort = await availablePort(),
  httpPort = await availablePort();
const bitcoin = process.env.BITCOIND || 'bitcoind',
  cli = process.env.BITCOIN_CLI || 'bitcoin-cli',
  ord = process.env.ORD || 'ord';
const core = join(work, 'core'),
  index = join(work, 'index');
await mkdir(core);
const coreArgs = ['-regtest', '-datadir=' + core, '-rpcport=' + rpcPort];
const invoke = async (bin, args) =>
  (await run(bin, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 60000 })).stdout.trim();
const btc = (...args) => invoke(cli, [...coreArgs, ...args.map(String)]);
const ordArgs = [
  '--regtest',
  '--data-dir',
  index,
  '--bitcoin-data-dir',
  core,
  '--bitcoin-rpc-url',
  'http://127.0.0.1:' + rpcPort,
];
const server = 'http://127.0.0.1:' + httpPort;
const wallet = async (...args) =>
  JSON.parse(await invoke(ord, [...ordArgs, 'wallet', '--server-url', server, ...args]));
let running = false,
  explorer;
try {
  const owner = createOwnerKey(),
    creator = Keypair.generate(),
    mint = Keypair.generate();
  const { client, conn, template, input } = bank({
    owner: owner.owner,
    creator: creator.publicKey,
    mint: mint.publicKey,
  });
  const draft = await buildLaunchTransaction(
    client,
    conn,
    { ...template, feeBps: 25 },
    { ...input, name: 'Satfold regtest fixture', symbol: 'SFTEST', firstBuyWbtc: '0', feeBps: 25 },
  );
  const tx = Transaction.from(Buffer.from(draft.transactionBase64, 'base64'));
  tx.sign(creator, mint);
  const wire = tx.serialize(),
    signature = bs58.encode(tx.signature);
  const authorization = signGenesisAuthorization(owner.ownerBackup, draft.digest, signature, wire, draft.manifest.protocol);
  const inscription = encodeLaunchInscription(draft.manifest, signature, authorization);
  const path = join(work, 'genesis.json');
  await writeFile(path, inscription);
  await invoke(bitcoin, [
    ...coreArgs,
    '-daemonwait',
    '-txindex=1',
    '-listen=0',
    '-connect=0',
    '-discover=0',
    '-fallbackfee=0.00002000',
  ]);
  running = true;
  const chainInfo = JSON.parse(await btc('getblockchaininfo'));
  if (chainInfo.chain !== 'regtest' || chainInfo.blocks !== 0)
    throw Error('Expected an empty isolated regtest chain.');
  explorer = spawn(
    ord,
    [
      ...ordArgs,
      '--index-cache-size',
      '33554432',
      'server',
      '--address',
      '127.0.0.1',
      '--http-port',
      String(httpPort),
      '--polling-interval',
      '250ms',
    ],
    { stdio: 'ignore' },
  );
  await until(async () => (await fetch(server + '/status')).ok);
  await wallet('create');
  const addr = (await wallet('receive')).addresses[0];
  await btc('generatetoaddress', 101, addr);
  const receipt = await wallet('inscribe', '--fee-rate', '1', '--postage', '10000sat', '--file', path);
  await btc('generatetoaddress', 6, addr);
  const inscriptionId = receipt.inscriptions[0].id;
  await until(async () => {
    const response = await fetch(server + '/content/' + inscriptionId);
    return response.ok && (await response.text()) === inscription;
  });
  const reveal = JSON.parse(await btc('getrawtransaction', receipt.reveal, 'true'));
  const head = JSON.parse(await btc('getblockheader', reveal.blockhash));
  const count = Number(await btc('getblockcount')),
    headers = [];
  for (let i = 0; i <= count; i++)
    headers.push(await btc('getblockheader', await btc('getblockhash', i), 'false'));
  const vector = {
    scope: VECTOR_SCOPE,
    inscription,
    solanaWireBase64: wire.toString('base64'),
    bitcoin: {
      txid: receipt.reveal,
      inscriptionId,
      blockHash: reveal.blockhash,
      blockHeight: head.height,
      rawTransaction: reveal.hex,
      rawCommit: await btc('getrawtransaction', receipt.commit),
      rawBlock: await btc('getblock', reveal.blockhash, 0),
      headers,
    },
  };
  vector.bitcoinOwnerReceipt = signBitcoinOwnerReceipt(
    {
      inscriptionId,
      commitHex: vector.bitcoin.rawCommit,
      revealHex: vector.bitcoin.rawTransaction,
    },
    owner.ownerBackup,
  );
  vector.proof = verifyGenesisVector(vector).proof;
  await writeFile(destination, JSON.stringify(vector, null, 2) + '\n', { flag: 'wx' });
  console.log(
    'Verified regtest inscription',
    inscriptionId,
    'at height',
    head.height,
    'with',
    reveal.confirmations,
    'confirmations.',
  );
  console.log(
    Buffer.byteLength(inscription),
    'body bytes,',
    reveal.vsize,
    'vbytes,',
    receipt.total_fees,
    'sats total commit and reveal fees.',
  );
} finally {
  explorer?.kill('SIGTERM');
  if (running) {
    await btc('stop').catch(() => {});
    await until(
      async () =>
        !(await btc('getblockcount')
          .then(() => true)
          .catch(() => false)),
    ).catch(() => {});
  }
  await rm(work, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
}
