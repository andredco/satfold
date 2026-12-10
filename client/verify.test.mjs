import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { verifyCheckpoint, verifyRecords } from './verify.mjs';
const read = (name) => readFileSync(new URL('../public/evidence/' + name, import.meta.url));
const json = (name) => JSON.parse(read(name));
const summary = json('summary.json');
const records = summary.transactions.map((t) => json(t.file));

test('issued supply and raw chain records reconstruct First Firing', () => {
  const result = verifyRecords(summary, records);
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.equal(result.checks.length, 6);
});
test('the archived transactions are bound to the published devnet signature', () => {
  const archive = read('replay.json'),
    anchor = json('devnet-anchor.json');
  assert(verifyCheckpoint(archive, anchor, records).passed);
  assert.throws(() => verifyCheckpoint(Buffer.concat([archive, Buffer.from(' ')]), anchor, records));
});
test('a changed supply or altered Bitcoin reveal fails closed', () => {
  assert.equal(verifyRecords({ ...summary, supply: { ...summary.supply, total: 99 } }, records).ok, false);
  const changed = structuredClone(records);
  const tx = changed.find((r) => r.chain === 'bitcoin');
  tx.rawHex = tx.rawHex.slice(0, -2) + 'ff';
  assert.equal(verifyRecords(summary, changed).ok, false);
});
