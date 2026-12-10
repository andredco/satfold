import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { verifyTimestamp } from './timestamp.mjs';
const file = (name) =>
  readFile(new URL('../public/evidence/' + name, import.meta.url));
test('the exact reference archive reaches both Bitcoin mainnet header roots through the specified transactions', async () => {
  const archive = await file('replay.json');
  const proof = JSON.parse(await file('bitcoin-anchor.json'));
  assert.deepEqual(
    (await verifyTimestamp(archive, proof)).map((p) => p.height),
    [979531, 979534],
  );
  await assert.rejects(
    verifyTimestamp(Buffer.concat([archive, Buffer.from(' ')]), proof),
  );
  proof.paths[0].txidStep++;
  await assert.rejects(verifyTimestamp(archive, proof));
});
