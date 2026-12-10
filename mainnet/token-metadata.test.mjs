import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Buffer } from 'node:buffer';
import { createTokenMedia } from '../server/token-media.mjs';
import {
  decodeMetadataAccount,
  imageType,
  metadataForLaunch,
  makeMetadata,
  publicUrl,
} from './token-metadata.mjs';

const identity = { name: 'Fold', symbol: 'FOLD', description: 'Token art', website: 'https://example.org/' };
const cid = 'bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku';
const cid2 = 'bafkreigshcvhoybsvqq4cyntiqbqh5rd5bqfzkadlxxd5q2q4nq5euatqe';
const sample = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNwDVL+DwADVAG6nF75wwAAAABJRU5ErkJggg==',
  'base64',
);
test('launch metadata keeps the uploaded public URI in the transaction and rejects unusable artwork locations', () => {
  const uri = 'https://gateway.pinata.cloud/ipfs/' + cid;
  assert.equal(metadataForLaunch({ ...identity, metadataUri: uri }).uri, uri);
  assert.equal(makeMetadata({ ...identity, image: uri }).image, uri);
  assert.equal(imageType(sample), 'image/png');
  assert.throws(() => imageType(Buffer.from('<svg/>')), /PNG/);
  for (const invalid of [
    'data:text/html,test',
    'https://localhost/a',
    'https://127.0.0.1/x',
    'https://user:pw@host.org/a',
  ])
    assert.throws(() => publicUrl(invalid), /public HTTPS/);
});
test('a finalized Metaplex account is bound to its mint and preserves the metadata pointer', () => {
  const mint = Buffer.alloc(32, 8);
  const str = (s) => {
    const prefix = Buffer.alloc(4);
    prefix.writeUInt32LE(Buffer.byteLength(s));
    return Buffer.concat([prefix, Buffer.from(s)]);
  };
  const uri = 'https://token.example.org/meta.json';
  const raw = Buffer.concat([
    Buffer.from([4]),
    Buffer.alloc(32, 1),
    mint,
    str('Solstice\0'),
    str('SOL\0'),
    str(uri),
  ]);
  assert.deepEqual(decodeMetadataAccount(raw, mint), { name: 'Solstice', symbol: 'SOL', uri });
  assert.throws(() => decodeMetadataAccount(raw, Buffer.alloc(32, 2)), /mint/);
  assert.throws(() => decodeMetadataAccount(raw.subarray(0, -2), mint), /length/);
});
test('localhost art publisher pins public image bytes then JSON, enforces same origin, and keeps secrets server-side', async () => {
  const pinned = [];
  const middleware = createTokenMedia({ SATFOLD_PINATA_JWT: 'test-only' }, async (url, options) => {
    assert.equal(url, 'https://uploads.pinata.cloud/v3/files');
    assert.equal(options.headers.Authorization, 'Bearer test-only');
    assert.equal(options.body.get('network'), 'public');
    pinned.push(options.body.get('file'));
    return Response.json({ data: { cid: pinned.length === 1 ? cid : cid2 } });
  });
  const server = createServer(middleware);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port,
    url = origin + '/api/mainnet/token-media';
  const options = (from, artwork) => ({
    method: 'POST',
    headers: { Origin: from, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...identity, artwork }),
  });
  try {
    assert.deepEqual(await (await fetch(url)).json(), { enabled: true, service: 'Pinata' });
    assert.equal((await fetch(url, options('https://wrong.example', sample.toString('base64')))).status, 403);
    assert.equal((await fetch(url, options(origin, 'abc'))).status, 400);
    assert.equal(pinned.length, 0);
    const resp = await fetch(url, options(origin, sample.toString('base64')));
    assert.equal(resp.status, 201);
    const r = await resp.json();
    assert.equal(r.image, 'https://gateway.pinata.cloud/ipfs/' + cid);
    assert.equal(r.uri, 'https://gateway.pinata.cloud/ipfs/' + cid2);
    assert.deepEqual(Buffer.from(await pinned[0].arrayBuffer()), sample);
    assert.deepEqual(JSON.parse(await pinned[1].text()), {
      name: 'Fold',
      symbol: 'FOLD',
      description: identity.description,
      external_url: identity.website,
      image: r.image,
    });
    assert.ok(!JSON.stringify(r).includes('test-only'));
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
