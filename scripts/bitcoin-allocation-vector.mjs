// Generate only on a new isolated regtest chain. Output contains public transactions and proofs.
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Keypair, Transaction as SolanaTransaction } from '@solana/web3.js';
import { payments, networks, Psbt } from 'bitcoinjs-lib';
import * as ecc from '@bitcoinerlab/secp256k1';
import bs58 from 'bs58';
import { createOwnerKey } from '../client/crypto-browser.mjs';
import { bank } from '../demo/launch-fixture.mjs';
import { buildLaunchTransaction } from '../mainnet/meteora.mjs';
import { signGenesisAuthorization } from '../mainnet/launch-attestation.mjs';
import { encodeLaunchInscription } from '../mainnet/profile.mjs';
import { BITCOIN_GENESIS } from '../mainnet/bitcoin.mjs';
import { VECTOR_SCOPE } from '../mainnet/launch-vector.mjs';
import {
  ALLOCATION_VECTOR_SCOPE,
  allocationBinding,
  allocationCommitment,
  verifyInventoryBinding,
  prepareAllocationFill,
  validateAllocationPsbt,
  verifyAllocationFill,
  verifyAllocationVector,
} from '../mainnet/bitcoin-allocation.mjs';

const destination = process.argv[2];
if (!destination) throw Error('Supply an output JSON path.');
const port = async () => {
  const s = createServer();
  await new Promise((ok, fail) => s.once('error', fail).listen(0, '127.0.0.1', ok));
  const p = s.address().port;
  await new Promise((ok) => s.close(ok));
  return p;
};
const until = async (task) => {
  const end = Date.now() + 45000;
  do {
    if (await task().catch(() => false)) return;
    await new Promise((ok) => setTimeout(ok, 180));
  } while (Date.now() < end);
  throw Error('Isolated regtest service did not become ready.');
};
const invoke = promisify(execFile);
const run = async (bin, args) =>
  (await invoke(bin, args.map(String), { maxBuffer: 16 * 1024 * 1024, timeout: 60000 })).stdout.trim();
const work = await mkdtemp(join(tmpdir(), 'satfold-native-')),
  chain = join(work, 'chain');
await mkdir(chain);
const bitcoin = process.env.BITCOIND || 'bitcoind',
  cli = process.env.BITCOIN_CLI || 'bitcoin-cli',
  ord = process.env.ORD || 'ord';
const rpc = await port(),
  http = await port(),
  base = 'http://127.0.0.1:' + http;
const coreArgs = ['-regtest', '-datadir=' + chain, '-rpcport=' + rpc],
  btc = (...args) => run(cli, [...coreArgs, ...args]);
const wallet = (...args) => btc('-rpcwallet=miner', ...args);
const ordArgs = [
  '--regtest',
  '--data-dir',
  join(work, 'ord'),
  '--bitcoin-data-dir',
  chain,
  '--bitcoin-rpc-url',
  'http://127.0.0.1:' + rpc,
];
const ow = async (...args) =>
  JSON.parse(await run(ord, [...ordArgs, 'wallet', '--server-url', base, ...args]));
function party() {
  const key = randomBytes(32),
    publicKey = ecc.pointFromScalar(key, true);
  const p = payments.p2wpkh({ pubkey: publicKey, network: networks.regtest });
  return {
    address: p.address,
    script: Buffer.from(p.output).toString('hex'),
    signer: { publicKey, sign: (hash) => ecc.sign(hash, key) },
  };
}
let started = false,
  ordServer;
try {
  await run(bitcoin, [
    ...coreArgs,
    '-daemonwait',
    '-txindex=1',
    '-listen=0',
    '-connect=0',
    '-discover=0',
    '-fallbackfee=0.00002000',
  ]);
  started = true;
  if (
    JSON.parse(await btc('getblockchaininfo')).chain !== 'regtest' ||
    Number(await btc('getblockcount')) !== 0
  )
    throw Error('Expected fresh Bitcoin regtest.');
  await btc('createwallet', 'miner');
  const mining = await wallet('getnewaddress'),
    mine = (count) => btc('generatetoaddress', count, mining);
  await mine(101);
  ordServer = spawn(
    ord,
    [
      ...ordArgs,
      '--index-cache-size',
      '33554432',
      'server',
      '--address',
      '127.0.0.1',
      '--http-port',
      String(http),
      '--polling-interval',
      '250ms',
    ],
    { stdio: 'ignore' },
  );
  await until(async () => (await fetch(base + '/status')).ok);
  await ow('create');
  const ordAddress = (await ow('receive')).addresses[0];
  const seller = party(),
    buyer = party(),
    creator = Keypair.generate(),
    mint = Keypair.generate(),
    owner = createOwnerKey();
  const record = allocationBinding({
    bitcoinGenesis: BITCOIN_GENESIS,
    mint: mint.publicKey.toBase58(),
    ownerScript: seller.script,
  });
  const outputs = [{ [seller.address]: 0.00001 }, { data: allocationCommitment(record).slice(4) }];
  const funded = JSON.parse(
    await wallet(
      'walletcreatefundedpsbt',
      '[]',
      JSON.stringify(outputs),
      0,
      JSON.stringify({ changePosition: 2, fee_rate: 2 }),
    ),
  );
  const processed = JSON.parse(await wallet('walletprocesspsbt', funded.psbt)),
    bindingWire = JSON.parse(await btc('finalizepsbt', processed.psbt)).hex;
  const anchor = await btc('sendrawtransaction', bindingWire);
  await wallet('sendtoaddress', ordAddress, 0.01);
  const fundingId = await wallet('sendtoaddress', buyer.address, 0.005);
  await mine(6);
  const proof = async (txid) => {
    const tx = JSON.parse(await btc('getrawtransaction', txid, 'true'));
    return {
      rawTransaction: tx.hex,
      rawBlock: await btc('getblock', tx.blockhash, 0),
      blockHeight: JSON.parse(await btc('getblockheader', tx.blockhash)).height,
    };
  };
  const binding = await proof(anchor),
    checkpoint = await btc('getblockhash', binding.blockHeight + 5);
  const { client, conn, template, input } = bank({
    owner: owner.owner,
    creator: creator.publicKey,
    mint: mint.publicKey,
  });
  const draft = await buildLaunchTransaction(
    client,
    conn,
    { ...template, feeBps: 25 },
    {
      ...input,
      name: 'Satfold native fixture',
      symbol: 'SFNAT',
      firstBuyWbtc: '0',
      feeBps: 25,
      bitcoinInventory: anchor + ':0',
      bitcoinInventoryCheckpoint: checkpoint,
    },
  );
  const first = verifyInventoryBinding({ manifest: draft.manifest, rawTransaction: bindingWire });
  const solTx = SolanaTransaction.from(Buffer.from(draft.transactionBase64, 'base64'));
  solTx.sign(creator, mint);
  const solWire = solTx.serialize(),
    sig = bs58.encode(solTx.signature);
  const auth = signGenesisAuthorization(
      owner.ownerBackup,
      draft.digest,
      sig,
      solWire,
      draft.manifest.protocol,
    ),
    inscription = encodeLaunchInscription(draft.manifest, sig, auth);
  const path = join(work, 'native-genesis.json');
  await writeFile(path, inscription);
  const inscriptionTx = await ow('inscribe', '--fee-rate', '1', '--postage', '10000sat', '--file', path);
  await mine(6);
  await until(async () => {
    const r = await fetch(base + '/content/' + inscriptionTx.inscriptions[0].id);
    return r.ok && (await r.text()) === inscription;
  });
  const genesisProof = await proof(inscriptionTx.reveal),
    genesis = {
      scope: VECTOR_SCOPE,
      inscription,
      solanaWireBase64: solWire.toString('base64'),
      bitcoin: {
        ...genesisProof,
        blockHash: await btc('getblockhash', genesisProof.blockHeight),
        txid: inscriptionTx.reveal,
        inscriptionId: inscriptionTx.inscriptions[0].id,
        rawCommit: await btc('getrawtransaction', inscriptionTx.commit),
        headers: [],
      },
    };
  const buyerFunding = JSON.parse(await btc('getrawtransaction', fundingId, 'true')),
    fills = [];
  async function sale(inventory, from, to, funding, units) {
    const height = Number(await btc('getblockcount'));
    // This offline Solana fixture supplies illustrative terms to exercise the Bitcoin settlement arithmetic.
    const offer = prepareAllocationFill({
      inventory,
      funding,
      buyerScript: to.script,
      units,
      rateNumerator: '1',
      rateDenominator: '10000',
      quoteSlot: 123456,
      quoteHeight: height,
      expiryHeight: height + 3,
      maxPaymentSats: '120000',
      feeSats: '1200',
    });
    validateAllocationPsbt({ inventory, funding, ...offer, currentHeight: height });
    const psbt = Psbt.fromBase64(offer.psbtBase64);
    for (let i = 1; i <= funding.length; i++) psbt.signInput(i, to.signer);
    validateAllocationPsbt({
      inventory,
      funding,
      fill: offer.fill,
      psbtBase64: psbt.toBase64(),
      currentHeight: height,
    });
    psbt.signInput(0, from.signer);
    psbt.finalizeAllInputs();
    const raw = psbt.extractTransaction().toHex(),
      preflight = JSON.parse(await btc('testmempoolaccept', JSON.stringify([raw])));
    if (!preflight[0].allowed) throw Error('Core rejected regtest fill: ' + JSON.stringify(preflight));
    const txid = await btc('sendrawtransaction', raw);
    await mine(6);
    const included = await proof(txid),
      item = { ...included, fill: offer.fill, funding };
    fills.push(item);
    return verifyAllocationFill({
      inventory,
      fill: offer.fill,
      rawTransaction: raw,
      funding,
      settlementHeight: included.blockHeight,
    });
  }
  const purchase = await sale(
    first,
    seller,
    buyer,
    [
      {
        rawTransaction: buyerFunding.hex,
        vout: buyerFunding.vout.find((out) => out.scriptPubKey.hex === buyer.script).n,
      },
    ],
    '1000000000',
  );
  await sale(
    purchase.deliveryInventory,
    buyer,
    seller,
    [{ rawTransaction: fills[0].rawTransaction, vout: 1 }],
    '250000000',
  );
  const tip = Number(await btc('getblockcount'));
  for (let i = 0; i <= tip; i++)
    genesis.bitcoin.headers.push(await btc('getblockheader', await btc('getblockhash', i), 'false'));
  const activityBlocks = [];
  for (let i = binding.blockHeight; i <= tip; i++)
    activityBlocks.push(await btc('getblock', await btc('getblockhash', i), 0));
  const vector = {
    scope: ALLOCATION_VECTOR_SCOPE,
    activityBlocks,
    quoteScope: 'Illustrative offline Solana price/slot. Bitcoin Core mined both transactions on regtest.',
    genesis,
    binding,
    fills,
  };
  const summary = await verifyAllocationVector(vector);
  await writeFile(destination, JSON.stringify(vector, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify(summary, null, 2));
} finally {
  ordServer?.kill('SIGTERM');
  if (started) {
    await btc('stop').catch(() => {});
    await until(
      async () =>
        !(await btc('getblockcount')
          .then(() => true)
          .catch(() => false)),
    ).catch(() => {});
  }
  await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
