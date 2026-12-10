import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import {
  genesisCommitment,
  keyFingerprint,
  MEMO,
  validateGenesisTransaction,
} from '../protocol/index.mjs';

const enabled = process.env.KILNMARK_LOCAL_TESTS === '1';
const loopback = 'http://127.0.0.1:29510';
const devnet = 'https://api.devnet.solana.com';
const devnetGenesis = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';

test(
  'browser issuer resumes one signed launch and recovers its post-quantum owner',
  { skip: !enabled, timeout: 110000 },
  async (t) => {
    const fetchOriginal = globalThis.fetch;
    const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const storage = new Map();
    const sent = [];
    let interruptRead = false;
    let returnWrongNetwork = true;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value),
        removeItem: (key) => storage.delete(key),
      },
    });
    // web3.js selects its Fetch transport on first import. Install the test transport before importing it.
    globalThis.fetch = async (url, init) => {
      const source = new URL(url);
      assert([devnet, loopback].includes(source.origin), 'Unexpected request destination');
      const message = JSON.parse(init.body);
      if (source.origin === devnet && message.method === 'getGenesisHash') {
        return Response.json({
          jsonrpc: '2.0',
          id: message.id,
          result: returnWrongNetwork ? 'wrong-genesis' : devnetGenesis,
        });
      }
      if (interruptRead && source.origin === devnet && message.method === 'getTransaction') {
        interruptRead = false;
        throw new Error('simulated browser interruption');
      }
      if (source.origin === devnet && message.method === 'sendTransaction') sent.push(message.params[0]);
      return fetchOriginal(loopback, init);
    };
    t.after(() => {
      globalThis.fetch = fetchOriginal;
      if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor);
      else delete globalThis.localStorage;
    });

    // Use the application's module instance rather than the local demo's dependency copy.
    const requireRoot = createRequire(new URL('../package.json', import.meta.url));
    const { Connection, Keypair, Transaction } = requireRoot('@solana/web3.js');
    const local = new Connection(loopback, 'confirmed');
    const originalConfirm = Connection.prototype.confirmTransaction;
    // Confirmation subscriptions must use loopback WebSockets too.
    Connection.prototype.confirmTransaction = function (...args) {
      return originalConfirm.apply(local, args);
    };
    t.after(() => {
      Connection.prototype.confirmTransaction = originalConfirm;
    });
    const { preparePublicIssue, loadPublicCheckpoint, resumePublicIssue, verifyPublicGenesis } =
      await import('../client/publish.mjs');
    const payer = Keypair.generate();
    const deposit = await local.requestAirdrop(payer.publicKey, 1000000000);
    await local.confirmTransaction(deposit, 'confirmed');
    let walletSignatures = 0;
    const wallet = {
      async connect() {
        return { publicKey: payer.publicKey };
      },
      async signTransaction(tx) {
        walletSignatures++;
        tx.partialSign(payer);
        return tx;
      },
    };
    const prepared = await preparePublicIssue({
      name: 'Publisher integration',
      symbol: 'TRACE',
      totalSupply: '1200',
      bitcoinAllocation: '200',
    });
    const privateKey = createPrivateKey(prepared.ownerBackup);
    const publicKey = createPublicKey(privateKey);
    const owner = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    assert.equal(keyFingerprint(owner), prepared.ownerFingerprint);
    const challenge = Buffer.from('Kilnmark integration test owner recovery');
    assert(verify(null, challenge, publicKey, sign(null, challenge, privateKey)));

    await assert.rejects(prepared.publish(wallet), /different network/);
    assert.equal(walletSignatures, 0);
    returnWrongNetwork = false;
    interruptRead = true;
    await assert.rejects(prepared.publish(wallet), /simulated browser interruption/);
    const before = loadPublicCheckpoint();
    assert(before);
    assert.equal(walletSignatures, 1);
    assert.equal(sent.length, 0);
    assert.equal(before.genesis.owner, owner);
    assert(!JSON.stringify(before).includes('PRIVATE KEY'));
    const result = await resumePublicIssue();
    assert(result.finalized);
    assert.equal(result.signature, before.signature);
    assert.equal(sent.length, 1);
    assert.equal(sent[0], before.wire);
    const again = await prepared.publish(wallet);
    assert.equal(again.signature, result.signature);
    assert.equal(walletSignatures, 1);
    assert.equal(sent.length, 1);
    assert(await verifyPublicGenesis(result.genesis));

    const rawResult = await fetchOriginal(loopback, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getTransaction',
        params: [
          result.signature,
          { encoding: 'base64', commitment: 'finalized', maxSupportedTransactionVersion: 0 },
        ],
      }),
    });
    const raw = (await rawResult.json()).result;
    assert(raw && raw.meta.err === null);
    assert.equal(raw.transaction[0], before.wire);
    const tx = Transaction.from(Buffer.from(raw.transaction[0], 'base64'));
    assert(tx.verifySignatures());
    const signedMemo = tx.instructions.find((ix) => ix.programId.toBase58() === MEMO);
    assert.equal(
      signedMemo.data.toString(),
      'kilnmark/0.1 genesis ' + genesisCommitment(result.genesis)
    );
    const response = await fetchOriginal(loopback, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'getTransaction',
        params: [result.signature, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 0 }],
      }),
    });
    const observed = (await response.json()).result;
    validateGenesisTransaction(result.genesis, observed);
    assert.throws(() => validateGenesisTransaction({ ...result.genesis, cap: '9999' }, observed));
  }
);
