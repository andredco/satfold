import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLaunchDirectory } from '../server/launch-directory.mjs';
import { getVerifiedLaunch, listVerifiedLaunches } from './registry.mjs';

const config = '11111111111111111111111111111111';
const mint = 'So11111111111111111111111111111111111111112';
const configHash = 'a'.repeat(64);
const id = (n) => n.repeat(64) + 'i0';
const checked = ['bitcoin', 'record', 'solana', 'issue', 'supply'].map((key) => ({
  id: key,
  status: 'passed',
}));
const record = (inscriptionId) => ({
  inscriptionId,
  checks: checked,
  manifest: { protocol: 'kilnmark/dbc-1', config, configHash, mint },
  solanaSlot: 100,
  allocation: {},
  status: 'incomplete',
});

async function serve(root, inspect) {
  const directory = createLaunchDirectory(root, inspect);
  const server = createServer(directory);
  server.on('close', directory.close);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const url = origin + '/api/mainnet/launches';
  return {
    query: async (pins, offset = 0, limit = 12, known = []) =>
      (
        await fetch(url + '/query', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: origin },
          body: JSON.stringify({ pins, offset, limit, known }),
        })
      ).json(),
    read: async (query = '') =>
      (await fetch(url + '?config=' + config + '&hash=' + configHash + query)).json(),
    post: (inscriptionId, originHeader = origin, digest = configHash) =>
      fetch(url, {
        method: 'POST',
        headers: { Origin: originHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({ inscriptionId, config, configHash: digest }),
      }),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('the shared registry verifies both chains, deduplicates concurrent and replayed mint registrations, and survives restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kilnmark-registry-'));
  let inspections = 0;
  const app = await serve(dir, async (inscriptionId) => {
    inspections++;
    await new Promise((resolve) => setTimeout(resolve, 25));
    if (inscriptionId === id('e')) return { ...record(inscriptionId), checks: checked.slice(0, 4) };
    if (inscriptionId === id('d')) return { ...record(inscriptionId), status: 'invalid' };
    return record(inscriptionId);
  });
  try {
    assert.deepEqual(await app.read(), { ids: [], total: 0, shared: [] });
    assert.equal((await app.post(id('a'), 'http://other.example')).status, 403);
    assert.equal((await app.post('x')).status, 400);
    assert.equal(inspections, 0);
    assert.equal((await app.post(id('e'))).status, 409);
    assert.equal((await app.post(id('d'))).status, 422);
    assert.equal((await app.post(id('a'), undefined, 'b'.repeat(64))).status, 422);
    assert.deepEqual(await app.read(), { ids: [], total: 0, shared: [] });
    const replies = await Promise.all([app.post(id('a')), app.post(id('a'))]);
    assert.deepEqual(
      replies.map((r) => r.status),
      [200, 200],
    );
    assert.equal(inspections, 4);
    const duplicate = await (await app.post(id('b'))).json();
    assert.equal(duplicate.canonicalId, id('a'));
    const secondPage = await app.read('&known=' + id('b') + ',' + id('a') + '&limit=1&offset=1');
    assert.deepEqual(secondPage, { ids: [id('b')], shared: [], total: 2 });
    assert.ok((await app.read('&limit=1000000')).error);
    assert.deepEqual(await app.read(), { ids: [id('a')], total: 1, shared: [id('a')] });
  } finally {
    await app.close();
  }
  const reopened = await serve(dir, () => {
    throw Error('Reading an index should not re-admit a mint.');
  });
  try {
    assert.deepEqual(await reopened.read(), { ids: [id('a')], total: 1, shared: [id('a')] });
  } finally {
    await reopened.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('the shared directory combines admitted fee tiers and paginates by finalized launch slot', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'satfold-catalog-'));
  const high = 'f'.repeat(64);
  const app = await serve(dir, async (receipt) => {
    const low = receipt === id('a');
    return {
      ...record(receipt),
      solanaSlot: low ? 10 : 20,
      manifest: {
        ...record(receipt).manifest,
        config,
        configHash: low ? configHash : high,
        mint: low ? mint : config,
      },
    };
  });
  try {
    assert.equal((await app.post(id('a'))).status, 200);
    assert.equal((await app.post(id('b'), undefined, high)).status, 200);
    const pins = [
      [config, configHash],
      [config, high],
    ];
    assert.deepEqual(await app.query(pins, 0, 1), { ids: [id('b')], shared: [id('b')], total: 2 });
    assert.deepEqual((await app.query(pins, 1, 1)).ids, [id('a')]);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('browse pagination preserves hints beyond the first 128 when multiple fee tiers are selected', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'satfold-directory-pages-'));
  const app = await serve(dir, async () => {
    throw Error('Read-only directory query');
  });
  try {
    const pins = [
      [config, configHash],
      [mint, 'b'.repeat(64)],
    ];
    const known = Array.from({ length: 168 }, (_, n) => n.toString(16).padStart(64, '0') + 'i0');
    const page = await app.query(pins, 160, 12, [...known, known[0]]);
    assert.equal(page.total, known.length);
    assert.deepEqual(page.ids, known.slice(160));
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('only historical legacy genesis and fully attested new issues enter the directory', async () => {
  const { ATTESTED_PROFILE, FIRST_ATTESTED_SLOT, LEGACY_PROFILE } = await import('./preset.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'satfold-admission-'));
  const app = await serve(dir, async (receipt) => {
    const r = record(receipt);
    const v2 = receipt === id('c') || receipt === id('d');
    r.manifest.protocol = v2 ? ATTESTED_PROFILE : LEGACY_PROFILE;
    r.solanaSlot = receipt === id('a') ? FIRST_ATTESTED_SLOT - 1 : FIRST_ATTESTED_SLOT;
    if (receipt === id('d')) r.checks = [...r.checks, { id: 'attestation', status: 'passed' }];
    return r;
  });
  try {
    assert.equal((await app.post(id('a'))).status, 200);
    const legacy = await app.post(id('b'));
    assert.equal(legacy.status, 422);
    assert.match((await legacy.json()).error, /historical-format receipt/);
    assert.equal((await app.post(id('c'))).status, 409);
    assert.equal((await app.post(id('d'))).status, 200);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('listing requires an active pin, and malformed direct token URLs fail before network access', async () => {
  const feed = await listVerifiedLaunches();
  assert.equal(feed.templateMissing, true);
  assert.deepEqual(feed.launches, []);
  await assert.rejects(getVerifiedLaunch('a mint address'), /inscription ID/);
  await assert.rejects(getVerifiedLaunch(id('a')), /Activate/);
  await assert.rejects(listVerifiedLaunches({ pageSize: 100000 }), /Invalid/);
});
