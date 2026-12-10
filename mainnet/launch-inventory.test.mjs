import test from 'node:test';
import assert from 'node:assert/strict';
import { Psbt, Transaction, address } from 'bitcoinjs-lib';
import { Keypair, Transaction as SolanaTransaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { inventoryPlan, readLaunchInventory, assertInventoryUnspent } from './launch-inventory.mjs';
import { createInventoryPsbt } from '../scripts/prepare-inventory.mjs';
import { bank } from '../demo/launch-fixture.mjs';
import { buildLaunchTransaction } from './meteora.mjs';
import { createOwnerKey } from '../client/crypto-browser.mjs';
import { signGenesisAuthorization } from './launch-attestation.mjs';
import { encodeLaunchInscription, decodeLaunchInscription } from './profile.mjs';
import { INVENTORY_PROFILE, eligibleGenesisProfile } from './preset.mjs';
import { blankLaunch, restoreExport } from '../web/launch-draft.mjs';
const controller = address.toBech32(Buffer.alloc(20, 2), 0, 'bc');
const checkpoint = '1'.repeat(64);

test('new launches start with native Bitcoin trading while import preserves legacy registration-only drafts', async () => {
  assert.equal(blankLaunch.inventoryEnabled, true);
  const fields = {
    stage: 'unsigned-draft',
    network: 'mainnet',
    name: 'Existing token',
    symbol: 'OLD',
    feeBps: 100,
  };
  for (const value of [undefined, false, true]) {
    const saved = { ...fields, inventoryEnabled: value };
    const loaded = await restoreExport(new File([JSON.stringify(saved)], 'launch.json'));
    assert.equal(loaded.fields.inventoryEnabled, value === true);
  }
});

function unsigned(mint, postage = 1000n) {
  const plan = inventoryPlan(mint, controller);
  const psbt = new Psbt();
  psbt.addInput({
    hash: Buffer.alloc(32, 9),
    index: 1,
    witnessUtxo: { script: Buffer.from(plan.ownerScript, 'hex'), value: 5000n },
  });
  psbt.addOutput({ script: Buffer.from(plan.ownerScript, 'hex'), value: postage });
  psbt.addOutput({ script: Buffer.from('6a20' + plan.commitment, 'hex'), value: 0n });
  const tx = Transaction.fromBuffer(psbt.data.globalMap.unsignedTx.toBuffer());
  return {
    plan,
    tx,
    psbt,
    manifest: { mint, bitcoinInventory: tx.getId() + ':0', bitcoinInventoryCheckpoint: checkpoint },
  };
}

test('Bitcoin Core builder checks mint, postage, output positions and network before returning an unsigned PSBT', async () => {
  const mint = Keypair.generate().publicKey.toBase58(),
    { psbt, plan } = unsigned(mint);
  const prepare = (input, rpc, version = 320100) =>
    createInventoryPsbt(input, (method, ...args) =>
      method === 'getnetworkinfo' ? { version } : rpc(method, ...args),
    );
  const input = { mint, controller, wallet: 'funding-test', feeRate: '2.2' };
  let methods = [];
  const rpc = async (method, ...params) => {
    methods.push(method);
    if (method === 'getblockchaininfo') return { chain: 'main' };
    assert.equal(method, 'walletcreatefundedpsbt');
    assert.deepEqual(params.slice(4), ['true', '2', '0']);
    assert.deepEqual(JSON.parse(params[1]), [{ [controller]: '0.00001000' }, { data: plan.commitment }]);
    assert.equal(JSON.parse(params[3]).changePosition, 2);
    assert.equal(JSON.parse(params[3]).fee_rate, '2.2');
    return { psbt: psbt.toBase64(), changepos: -1, fee: 0.00004 };
  };
  const result = await prepare(input, rpc);
  assert.deepEqual(methods, ['getblockchaininfo', 'walletcreatefundedpsbt']);
  assert.equal(result.psbt, psbt.toBase64());
  assert.equal(result.feeSats, '4000');
  assert.equal(result.postageSats, '1000');
  await assert.rejects(
    prepare(input, async () => ({ chain: 'regtest' })),
    /mainnet/,
  );
  for (const wrong of [unsigned(mint, 999n), unsigned(Keypair.generate().publicKey.toBase58())])
    await assert.rejects(
      prepare(input, async (method) =>
        method === 'getblockchaininfo' ? { chain: 'main' } : { psbt: wrong.psbt.toBase64(), changepos: -1 },
      ),
      /outpoint|mint/,
    );
  assert.throws(() => inventoryPlan(mint, address.toBech32(Buffer.alloc(20, 2), 0, 'tb')), /mainnet/);
  await assert.rejects(
    prepare(input, async (method) =>
      method === 'getblockchaininfo' ? { chain: 'main' } : { psbt: psbt.toBase64(), changepos: -1, fee: 1 },
    ),
    /mining fee/,
  );
  psbt.addOutput({ script: Buffer.from(plan.ownerScript, 'hex'), value: 1100n });
  await assert.rejects(
    prepare(input, async (method) =>
      method === 'getblockchaininfo'
        ? { chain: 'main' }
        : method === 'getaddressinfo'
          ? { ischange: false, ismine: true }
          : { psbt: psbt.toBase64(), changepos: 2, fee: 0.000029 },
    ),
    /change output/,
  );
});

test('public inventory proof requires six confirmations, witness when present, exact future mint and a corroborated linked checkpoint', async () => {
  const { manifest, tx } = unsigned(Keypair.generate().publicKey.toBase58());
  const result = {
    rawHex: tx.toHex(),
    merkleVerified: true,
    crossChecked: true,
    confirmations: 6,
    proofOfWorkVerified: true,
    blockHeight: 10,
    blockHash: '0'.repeat(63) + '2',
  };
  const block = { crossChecked: true, proofOfWorkVerified: true, height: 15, blockHash: checkpoint };
  let ancestry = 0;
  const readers = {
    transactionReader: async () => result,
    blockReader: async () => block,
    ancestryReader: async (a, b) => {
      assert.deepEqual(a, result);
      assert.deepEqual(b, block);
      ancestry++;
    },
  };
  const proof = await readLaunchInventory(manifest, readers);
  assert.equal(ancestry, 1);
  assert.equal(proof.units, '500000000000000');
  assert.equal(proof.checkpointHash, checkpoint);
  assert.equal(proof.outpoint, manifest.bitcoinInventory);
  await assert.rejects(
    readLaunchInventory({ ...manifest, mint: Keypair.generate().publicKey.toBase58() }, readers),
    { name: 'InventoryMismatch' },
  );
  await assert.rejects(
    readLaunchInventory({ ...manifest, bitcoinInventoryCheckpoint: '2'.repeat(64) }, readers),
    { name: 'InventoryMismatch' },
  );
  await assert.rejects(
    readLaunchInventory(manifest, {
      ...readers,
      ancestryReader: async () => {
        throw Error('Wrong ancestry');
      },
    }),
    /ancestry/,
  );
  await assert.rejects(
    readLaunchInventory(manifest, {
      ...readers,
      transactionReader: async () => ({ ...result, confirmations: 5 }),
    }),
    /six confirmations/,
  );
  tx.setWitness(0, [Buffer.from([1])]);
  await assert.rejects(
    readLaunchInventory(manifest, {
      ...readers,
      transactionReader: async () => ({ ...result, rawHex: tx.toHex() }),
    }),
    /witness/,
  );
  const visited = [];
  await assertInventoryUnspent(manifest.bitcoinInventory, {
    fetchImpl: async (url) => {
      visited.push(url);
      return Response.json({ spent: false });
    },
  });
  assert.equal(visited.length, 2);
  await assert.rejects(
    assertInventoryUnspent(manifest.bitcoinInventory, {
      fetchImpl: async (url) => Response.json({ spent: url.includes('blockstream') }),
    }),
    /spent/,
  );
});

test('v3 launch preserves the fixed split and signs the inventory outpoint and confirmation checkpoint before inscription', async () => {
  const creator = Keypair.generate(),
    mint = Keypair.generate(),
    owner = createOwnerKey();
  const { conn, client, input, template } = bank({
    creator: creator.publicKey,
    mint: mint.publicKey,
    owner: owner.owner,
  });
  const { manifest } = unsigned(mint.publicKey.toBase58());
  const draft = await buildLaunchTransaction(
    client,
    conn,
    { ...template, feeBps: 25 },
    { ...input, ...manifest, feeBps: 25 },
  );
  assert.equal(draft.manifest.protocol, INVENTORY_PROFILE);
  assert.equal(draft.manifest.solanaAllocation, '500000000000000');
  assert.equal(draft.manifest.cap, '1000000000000000');
  assert.ok(eligibleGenesisProfile(draft.manifest.protocol, 1));
  assert.match(draft.memo, /^satfold\/dbc-3 genesis [a-f0-9]{64}$/);
  const tx = SolanaTransaction.from(Buffer.from(draft.transactionBase64, 'base64'));
  tx.sign(creator, mint);
  const wire = tx.serialize(),
    signature = bs58.encode(tx.signature);
  const authorization = signGenesisAuthorization(
    owner.ownerBackup,
    draft.digest,
    signature,
    wire,
    INVENTORY_PROFILE,
  );
  const content = encodeLaunchInscription(draft.manifest, signature, authorization);
  const decoded = decodeLaunchInscription(Buffer.from(content));
  assert.equal(decoded.attestation.status, 'verified');
  assert.equal(decoded.manifest.bitcoinInventory, manifest.bitcoinInventory);
  assert.equal(decoded.manifest.bitcoinInventoryCheckpoint, checkpoint);
  for (const override of [
    { bitcoinInventory: '3'.repeat(64) + ':0' },
    { bitcoinInventoryCheckpoint: '0'.repeat(64) },
    { protocol: 'satfold/dbc-2' },
  ])
    assert.throws(() =>
      decodeLaunchInscription(Buffer.from(JSON.stringify({ ...JSON.parse(content), ...override }))),
    );
  const v2 = signGenesisAuthorization(owner.ownerBackup, draft.digest, signature, wire, 'satfold/dbc-2');
  assert.throws(() => encodeLaunchInscription(draft.manifest, signature, v2), /ML-DSA/);
});
