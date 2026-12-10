import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Psbt, Transaction } from 'bitcoinjs-lib';
import { publicOrigin } from '../server/shared-origin.mjs';
import { createSharedService, verifiedReleasePins } from '../server/shared-api.mjs';
import { MAINNET } from './meteora.mjs';
import { MAINNET_SUPPLY } from './preset.mjs';
import { decodeLaunchInscription } from './profile.mjs';
import { prepareAllocationFill, verifyInventoryBinding } from './bitcoin-allocation.mjs';

const origin = 'https://launch.example.org',
  other = 'https://other.example.org';
const fixture = JSON.parse(
  await readFile(new URL('../public/evidence/bitcoin-allocation-settlement.json', import.meta.url)),
);
const { manifest } = decodeLaunchInscription(Buffer.from(fixture.genesis.inscription));
const pin = { ...MAINNET_SUPPLY, config: manifest.config, configHash: manifest.configHash, feeBps: 25 };
const id = fixture.genesis.bitcoin.inscriptionId;
const receipt = {
  ok: true,
  status: 'verified-genesis',
  templateScope: 'release',
  inscriptionId: id,
  manifest,
  solanaSlot: 123456,
  allocation: {},
  inventory: { outpoint: manifest.bitcoinInventory, checkpointHash: manifest.bitcoinInventoryCheckpoint },
  checks: ['bitcoin', 'record', 'solana', 'issue', 'supply', 'inventory', 'attestation', 'template'].map(
    (id) => ({ id, status: 'passed' }),
  ),
};
async function start(t) {
  const root = await mkdtemp(join(tmpdir(), 'satfold-public-test-'));
  let pins = [pin],
    calls = 0;
  const server = createSharedService({
    origin,
    root,
    pins: () => pins,
    inspect: async () => {
      calls++;
      return receipt;
    },
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(async () => {
    await new Promise((done) => server.close(done));
    await rm(root, { recursive: true });
  });
  function send(path, { body, headers = {}, method = body ? 'POST' : 'GET' } = {}) {
    return new Promise((resolve, reject) => {
      const req = request(
        {
          hostname: '127.0.0.1',
          port: server.address().port,
          path,
          method,
          headers: {
            Host: 'launch.example.org',
            'X-Forwarded-Proto': 'https',
            ...(body && { 'Content-Type': 'application/json', Origin: origin }),
            ...headers,
          },
        },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (s) => (text += s));
          res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
        },
      );
      req.on('error', reject);
      req.end(body ? JSON.stringify(body) : undefined);
    });
  }
  return {
    send,
    disable: () => {
      pins = [];
    },
    count: () => calls,
  };
}
test('public configuration pins require their exact finalized account and secure origin', async () => {
  for (const value of [
    'http://launch.example.org',
    'https://localhost',
    'https://name:pw@launch.example.org',
    'https://launch.example.org/path',
    'https://*.example.org',
  ])
    assert.throws(() => publicOrigin(value));
  assert.equal(publicOrigin(origin), origin);
  const proof = {
    ...pin,
    quoteMint: MAINNET.wbtcMint,
    tokenType: 0,
    tokenUpdateAuthority: 1,
    fixedTokenSupplyFlag: 1,
    migrationOption: 1,
    postMigrationSupply: pin.solanaAllocation,
  };
  assert.deepEqual(await verifiedReleasePins([pin], async () => proof), [pin]);
  await assert.rejects(verifiedReleasePins([pin], async () => ({ ...proof, feeBps: 26 })));
  assert.deepEqual(await verifiedReleasePins([{ ...pin, feeBps: null }], async () => proof), []);
});
test('two proxy clients register, list and exchange signed orders only under a verified public pin', async (t) => {
  const { send, disable, count } = await start(t),
    shared = '/api/mainnet';
  const reg = { inscriptionId: id, config: pin.config, configHash: pin.configHash };
  const { status: healthStatus, body: health } = await send(shared + '/shared-status');
  assert.equal(healthStatus, 200);
  assert.equal(health.origin, origin);
  for (const [headers, path] of [
    [{ Host: 'other.example.org' }, '/shared-status'],
    [{ 'X-Forwarded-Proto': 'http' }, '/shared-status'],
    [{ Host: 'localhost', 'X-Forwarded-Host': 'launch.example.org' }, '/shared-status'],
    [{ Origin: other }, '/shared-status'],
  ])
    assert.equal((await send(shared + path, { headers })).status, 403);
  for (const path of ['/api/mainnet/token-media', '/api/launch', '/api/status', '/evidence/local/job'])
    assert.equal((await send(path)).status, 404);
  assert.equal((await send(shared + '/launches', { body: reg, headers: { Origin: other } })).status, 403);
  assert.equal((await send(shared + '/launches', { body: reg, headers: { Origin: '' } })).status, 403);
  assert.equal(
    (await send(shared + '/launches', { body: { ...reg, configHash: 'e'.repeat(64) } })).status,
    403,
  );
  assert.equal((await send(shared + '/bitcoin-orders?mint=' + manifest.mint)).status, 404);
  assert.equal((await send(shared + '/launches', { body: reg })).status, 200);
  assert.equal((await send(shared + '/launches', { body: reg })).status, 200);
  assert.equal(count(), 1);
  const list = await send(shared + '/launches?config=' + pin.config + '&hash=' + pin.configHash);
  assert.deepEqual(list.body.shared, [id]);
  const query = { pins: [[pin.config, pin.configHash]], offset: 0, limit: 10, known: [] };
  assert.deepEqual((await send(shared + '/launches/query', { body: query })).body.shared, [id]);
  assert.equal(
    (await send(shared + '/launches/query', { body: { ...query, pins: [[pin.config, 'a'.repeat(64)]] } }))
      .status,
    403,
  );
  const inventory = verifyInventoryBinding({ manifest, rawTransaction: fixture.binding.rawTransaction });
  const { fill, funding, rawTransaction } = fixture.fills[0],
    psbt = Psbt.fromBase64(prepareAllocationFill({ ...fill, inventory, funding }).psbtBase64);
  const tx = Transaction.fromHex(rawTransaction),
    [signature, pubkey] = tx.ins[1].witness;
  psbt.updateInput(1, { partialSig: [{ signature, pubkey }] });
  const order = {
    format: 'satfold/bitcoin-order/1',
    inscriptionId: id,
    mint: manifest.mint,
    inventory,
    fill,
    funding,
    psbtBase64: psbt.toBase64(),
  };
  assert.equal(
    (
      await send(shared + '/bitcoin-orders', {
        body: { order: { ...order, inscriptionId: 'a'.repeat(64) + 'i0' } },
      })
    ).status,
    404,
  );
  assert.equal((await send(shared + '/bitcoin-orders', { body: { order } })).status, 200);
  assert.equal((await send(shared + '/bitcoin-orders', { body: { order } })).status, 200);
  const book = await send(shared + '/bitcoin-orders?mint=' + manifest.mint);
  assert.equal(book.body.length, 1);
  assert.equal(
    (await send(shared + '/bitcoin-orders', { body: { order, signed: rawTransaction } })).status,
    200,
  );
  assert.equal((await send(shared + '/bitcoin-orders?txid=' + tx.getId())).body.inscriptionId, id);
  disable();
  for (const path of [
    '/shared-status',
    '/launches?config=' + pin.config + '&hash=' + pin.configHash,
    '/bitcoin-orders?mint=' + manifest.mint,
  ])
    assert.equal((await send(shared + path)).status, 503);
});
