import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Keypair, Transaction } from '@solana/web3.js';
import { decodeLaunchInscription, encodeLaunchInscription, validateManifest } from './profile.mjs';
import { checkWireBinding } from './launch-attestation.mjs';
import { verifyGenesisVector } from './launch-vector.mjs';
import { createOwnerKey } from '../client/crypto-browser.mjs';
import { bank } from '../demo/launch-fixture.mjs';
import { MAINNET, buildLaunchTransaction } from './meteora.mjs';
import { signReviewed, inspectReceipt, findReceipts } from './issuer.mjs';

const vector = JSON.parse(
  readFileSync(new URL('../public/evidence/satfold-genesis-vector.json', import.meta.url)),
);
const capture = JSON.parse(vector.inscription);
const change = (base64) => (base64.startsWith('A') ? 'B' : 'A') + base64.slice(1);

test('regtest v2 example validates its real Ordinals reveal, signed Solana wire and independent FIPS 204 signature', () => {
  const result = verifyGenesisVector(vector),
    proof = result.proof;
  assert.equal(result.signatureBytes, 2420);
  assert.equal(vector.bitcoin.headers.length - vector.bitcoin.blockHeight, 6);
  const key = createPublicKey({
    key: Buffer.from(proof.publicKeySpkiBase64, 'base64'),
    type: 'spki',
    format: 'der',
  });
  const message = Buffer.from(proof.messageBase64, 'base64'),
    signature = Buffer.from(proof.signatureBase64, 'base64');
  assert.ok(verify(null, message, key, signature));
  message[message.length - 1] ^= 1;
  assert.equal(verify(null, message, key, signature), false);
  const { manifest, signature: txid } = decodeLaunchInscription(Buffer.from(vector.inscription));
  assert.equal(encodeLaunchInscription(manifest, txid, capture), vector.inscription);
  assert.match(validateManifest(manifest).memo, /^satfold\/dbc-2 genesis [a-f0-9]{64}$/);
});

test('v2 rejects missing, malleable, transplanted or re-encoded genesis authorizations and modified chain evidence', () => {
  for (const mutation of [
    { ownerSig: undefined },
    { ownerSig: change(capture.ownerSig) },
    { solanaWireDigest: 'a'.repeat(64) },
    { solanaWireDigest: [capture.solanaWireDigest] },
    { launchTx: capture.launchTx.slice(0, -1) + (capture.launchTx.endsWith('1') ? '2' : '1') },
    { creator: capture.mint },
    { name: 'Different token' },
    { owner: createOwnerKey().owner },
    { cap: '2000000000000000' },
    { protocol: 'kilnmark/dbc-1' },
    { ownerSig: capture.ownerSig.replace('=', '') },
  ]) {
    assert.throws(() => decodeLaunchInscription(Buffer.from(JSON.stringify({ ...capture, ...mutation }))));
  }
  assert.throws(() => verifyGenesisVector({ ...vector, solanaWireBase64: change(vector.solanaWireBase64) }));
  assert.throws(() =>
    verifyGenesisVector({
      ...vector,
      bitcoin: { ...vector.bitcoin, headers: vector.bitcoin.headers.slice(0, -1) },
    }),
  );
  assert.throws(() =>
    verifyGenesisVector({
      ...vector,
      bitcoin: { ...vector.bitcoin, rawTransaction: vector.bitcoin.rawCommit },
    }),
  );
  assert.throws(() => verifyGenesisVector({ ...vector, proof: { ...vector.proof, messageBase64: 'AAAA' } }));
});

test('wallet signing saves a public v2 recovery receipt and binds the actual first-buy transaction before the first possible send', async (t) => {
  const creator = Keypair.generate(),
    mint = Keypair.generate(),
    owner = createOwnerKey();
  const { client, conn, template, input } = bank({
    creator: creator.publicKey,
    mint: mint.publicKey,
    owner: owner.owner,
  });
  const pin = { ...template, feeBps: 25 };
  const entries = new Map([['kilnmark:mainnet:operator:active:fee:' + pin.config, JSON.stringify(pin)]]);
  const store = {
    get length() {
      return entries.size;
    },
    key: (i) => [...entries.keys()][i],
    getItem: (k) => entries.get(k) ?? null,
    setItem: (k, v) => entries.set(k, v),
  };
  for (const [key, value] of Object.entries({ location: { hostname: '127.0.0.1' }, localStorage: store })) {
    const existing = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => (existing ? Object.defineProperty(globalThis, key, existing) : delete globalThis[key]));
  }
  const methods = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const { method } = JSON.parse(options.body);
    methods.push(method);
    const returns = {
      getGenesisHash: MAINNET.genesisHash,
      getBlockHeight: 1,
      getSignatureStatuses: { value: [null] },
    };
    assert.ok(Object.hasOwn(returns, method), method);
    return Response.json({ result: returns[method] });
  });
  const draft = await buildLaunchTransaction(client, conn, pin, {
    ...input,
    firstBuyWbtc: '0.00000100',
    slippageBps: 50,
    feeBps: 25,
  });
  const wallet = {
    publicKey: creator.publicKey,
    signTransaction: async (tx) => {
      tx.partialSign(creator);
      return tx;
    },
  };
  const receipt = await signReviewed(draft, { mint, ...owner }, wallet, store);
  const result = await inspectReceipt(receipt);
  assert.equal(result.state, 'unconfirmed');
  assert.deepEqual(findReceipts(store), [receipt]);
  assert.ok(!JSON.stringify(receipt).includes('PRIVATE KEY'));
  assert.ok(!methods.includes('sendTransaction'));
  const wire = Buffer.from(receipt.wire, 'base64');
  const tx = Transaction.from(wire);
  assert.equal(tx.instructions.filter((ix) => ix.programId.toBase58() === MAINNET.dbcProgram).length, 2);
  checkWireBinding(wire, receipt.signature, receipt.authorization.solanaWireDigest);
  assert.equal(
    decodeLaunchInscription(
      Buffer.from(encodeLaunchInscription(receipt.manifest, receipt.signature, receipt.authorization)),
    ).attestation.status,
    'verified',
  );
  await assert.rejects(inspectReceipt({ ...receipt, authorization: undefined }), /ML-DSA/);
  await assert.rejects(
    inspectReceipt({
      ...receipt,
      authorization: { ...receipt.authorization, ownerSig: change(receipt.authorization.ownerSig) },
    }),
    /ML-DSA/,
  );
});

test('finalized raw wire, parsed execution, signer identities and v0 lookup addresses must agree', async () => {
  const { verifyFinalizedLaunchWire } = await import('./launch-attestation.mjs');
  const { AddressLookupTableAccount, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction } =
    await import('@solana/web3.js');
  const { sha256Hex } = await import('../client/crypto-browser.mjs');
  const bs58 = (await import('bs58')).default;
  const payer = Keypair.generate(),
    destination = Keypair.generate().publicKey;
  const lookup = new AddressLookupTableAccount({
    key: Keypair.generate().publicKey,
    state: {
      deactivationSlot: 18446744073709551615n,
      lastExtendedSlot: 1,
      lastExtendedSlotStartIndex: 0,
      authority: undefined,
      addresses: [destination],
    },
  });
  const v0 = new VersionedTransaction(
    new TransactionMessage({
      payerKey: payer.publicKey,
      recentBlockhash: Keypair.generate().publicKey.toBase58(),
      instructions: [
        SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: destination, lamports: 10 }),
      ],
    }).compileToV0Message([lookup]),
  );
  v0.sign([payer]);
  const lookupAccounts = { writable: [destination], readonly: [] };
  for (const [wire, loaded] of [
    [Buffer.from(vector.solanaWireBase64, 'base64'), { writable: [], readonly: [] }],
    [Buffer.from(v0.serialize()), lookupAccounts],
  ]) {
    const tx = VersionedTransaction.deserialize(wire),
      m = tx.message,
      keys = m.getAccountKeys({ accountKeysFromLookups: loaded });
    const signatures = tx.signatures.map((s) => bs58.encode(s));
    const parsed = {
      slot: 359,
      meta: { err: null },
      transaction: {
        signatures,
        message: {
          accountKeys: Array.from({ length: keys.length }, (_, i) => ({
            pubkey: keys.get(i).toBase58(),
            signer: m.isAccountSigner(i),
          })),
          instructions: m.compiledInstructions.map((i) => {
            const programId = keys.get(i.programIdIndex).toBase58();
            return programId === 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'
              ? { programId, parsed: Buffer.from(i.data).toString('utf8') }
              : {
                  programId,
                  data: bs58.encode(i.data),
                  accounts: i.accountKeyIndexes.map((k) => keys.get(k).toBase58()),
                };
          }),
        },
      },
    };
    const raw = {
      slot: 359,
      meta: {
        err: null,
        loadedAddresses: { writable: loaded.writable.map((k) => k.toBase58()), readonly: [] },
      },
      transaction: [wire.toString('base64'), 'base64'],
    };
    const digest = sha256Hex(wire);
    await verifyFinalizedLaunchWire(raw, parsed, signatures[0], digest);
    await assert.rejects(verifyFinalizedLaunchWire({ ...raw, slot: 360 }, parsed, signatures[0], digest));
    const altered = structuredClone(parsed);
    altered.transaction.message.accountKeys[0].signer = false;
    await assert.rejects(verifyFinalizedLaunchWire(raw, altered, signatures[0], digest), /signers/);
    const different = structuredClone(parsed);
    different.transaction.message.instructions[0].data = '1';
    await assert.rejects(verifyFinalizedLaunchWire(raw, different, signatures[0], digest), /instructions/);
    if (loaded.writable.length) {
      const wrong = structuredClone(raw);
      wrong.meta.loadedAddresses.writable[0] = PublicKey.default.toBase58();
      await assert.rejects(verifyFinalizedLaunchWire(wrong, parsed, signatures[0], digest), /account keys/);
    }
    const forged = Buffer.from(wire);
    forged[1] ^= 1;
    const fakeID = bs58.encode(forged.subarray(1, 65)),
      f1 = structuredClone(raw),
      f2 = structuredClone(parsed);
    f1.transaction[0] = forged.toString('base64');
    f2.transaction.signatures[0] = fakeID;
    await assert.rejects(verifyFinalizedLaunchWire(f1, f2, fakeID, sha256Hex(forged)), /Ed25519/);
  }
});

test('owner receipts bind commit and reveal wire including witnesses, their roles, inscription context and exact Taproot linkage', async () => {
  const { Transaction: BitcoinTransaction } = await import('bitcoinjs-lib');
  const { inspectBitcoinReceiptInputs, signBitcoinOwnerReceipt, verifyBitcoinOwnerReceipt } = await import(
    './bitcoin-owner-receipt.mjs'
  );
  const receipt = vector.bitcoinOwnerReceipt;
  const observed = verifyBitcoinOwnerReceipt(receipt, vector.bitcoin.inscriptionId);
  assert.equal(observed.commit.txid, BitcoinTransaction.fromHex(vector.bitcoin.rawCommit).getId());
  assert.equal(observed.reveal.txid, vector.bitcoin.txid);
  assert.equal(observed.solanaWireDigest, capture.solanaWireDigest);
  assert.equal(Buffer.from(receipt.commitSignature, 'base64').length, 2420);
  assert.equal(Buffer.from(receipt.revealSignature, 'base64').length, 2420);
  assert.notEqual(receipt.revealSignature, receipt.commitSignature);
  assert.throws(
    () => verifyBitcoinOwnerReceipt({ ...receipt, commitSignature: receipt.revealSignature }),
    /commit owner signature/,
  );
  assert.throws(
    () => verifyBitcoinOwnerReceipt({ ...receipt, revealSignature: receipt.commitSignature }),
    /reveal owner signature/,
  );
  assert.throws(() => verifyBitcoinOwnerReceipt(receipt, 'f'.repeat(64) + 'i0'), /different inscription/);
  assert.throws(() => verifyBitcoinOwnerReceipt({ ...receipt, paidKey: 'unwanted' }), /Unexpected/);
  assert.throws(() => signBitcoinOwnerReceipt(receipt, createOwnerKey().ownerBackup), /ownership key/);
  const changedCommit = BitcoinTransaction.fromHex(receipt.commitHex);
  changedCommit.ins[0].witness[0][0] ^= 1;
  assert.equal(changedCommit.getId(), observed.commit.txid);
  assert.throws(
    () =>
      verifyGenesisVector({
        ...vector,
        bitcoinOwnerReceipt: undefined,
        bitcoin: { ...vector.bitcoin, rawCommit: changedCommit.toHex() },
      }),
    /precede the reveal/,
  );
  const other = BitcoinTransaction.fromHex(receipt.commitHex);
  other.locktime ^= 1;
  assert.throws(
    () => inspectBitcoinReceiptInputs({ ...receipt, commitHex: other.toHex() }),
    /does not spend/,
  );
  for (const role of ['commit', 'reveal']) {
    const field = role + 'Hex',
      tx = BitcoinTransaction.fromHex(receipt[field]);
    const oldTxId = tx.getId();
    tx.ins[0].witness[0][0] ^= 1;
    assert.equal(tx.getId(), oldTxId);
    assert.throws(() => verifyBitcoinOwnerReceipt({ ...receipt, [field]: tx.toHex() }), /owner signature/);
  }
  const altered = BitcoinTransaction.fromHex(receipt.revealHex);
  altered.ins[0].witness.at(-1)[0] ^= 1;
  assert.throws(() => inspectBitcoinReceiptInputs({ ...receipt, revealHex: altered.toHex() }));
  assert.throws(() =>
    verifyBitcoinOwnerReceipt({ ...receipt, commitHex: receipt.revealHex, revealHex: receipt.commitHex }),
  );
});
