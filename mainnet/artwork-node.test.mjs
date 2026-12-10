import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTokenMedia } from '../server/token-media.mjs';

test('the project publisher requires a selected, reachable peer and enough storage to pin a launch', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'satfold-artwork-node-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const marker = join(directory, 'selected.json');
  const peerId = '1'.repeat(46);
  let answeringPeer = peerId;
  const calls = [];
  const request = async (url, options) => {
    assert.equal(options.method, 'POST');
    const path = new URL(url).pathname;
    calls.push(path);
    if (path === '/api/v0/id' && answeringPeer) return Response.json({ ID: answeringPeer });
    if (path === '/api/v0/repo/stat') return Response.json({ RepoSize: 255000000, StorageMax: 256000000 });
    throw Error('Unavailable');
  };
  const app = createServer(createTokenMedia({}, request, marker));
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => {
    app.closeAllConnections();
    return new Promise((resolve) => app.close(resolve));
  });
  const origin = 'http://127.0.0.1:' + app.address().port;
  const endpoint = origin + '/api/mainnet/token-media';
  const status = async () => (await fetch(endpoint)).json();
  assert.deepEqual(await status(), { enabled: false, service: null });
  assert.deepEqual(calls, []);
  await writeFile(marker, JSON.stringify({ peerId, apiPort: 20001, gatewayPort: 20002 }));
  assert.deepEqual(await status(), { enabled: true, service: 'Kubo' });
  const upload = await fetch(endpoint, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Local artwork', symbol: 'ART' }),
  });
  assert.equal(upload.status, 507);
  assert.equal(calls.includes('/api/v0/add'), false);
  answeringPeer = '2'.repeat(46);
  assert.deepEqual(await status(), { enabled: false, service: null });
  answeringPeer = null;
  assert.deepEqual(await status(), { enabled: false, service: null });
});
