import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { archivedSignature, signChallenge, checkSignature } from '../web/quantum-evidence.mjs';

test('exported archive and challenge signatures verify independently in Node and reject a changed message', () => {
  const archive = readFileSync(new URL('../public/evidence/replay.json', import.meta.url));
  const reference = archivedSignature(archive);
  const challenge = signChallenge('Kilnmark test');
  assert.notEqual(challenge.publicKeySpkiBase64, signChallenge('Kilnmark test').publicKeySpkiBase64);
  assert.throws(() => signChallenge(''));
  assert.throws(() => signChallenge('🎉'.repeat(129)));
  assert.throws(() => archivedSignature(Buffer.concat([archive, Buffer.from(' ')])));
  const directory = mkdtempSync(join(tmpdir(), 'kilnmark-signature-'));
  try {
    const verifier = new URL('../public/evidence/verify-ml-dsa.mjs', import.meta.url).pathname;
    const path = join(directory, 'proof.json');
    for (const proof of [reference.proof, challenge]) {
      const result = checkSignature(proof);
      writeFileSync(path, JSON.stringify(proof));
      const independent = spawnSync(process.execPath, [verifier, path], { encoding: 'utf8' });
      assert.equal(independent.status, 0, independent.stderr);
      assert.ok(independent.stdout.includes(result.fingerprint));
      const altered = { ...proof, messageBase64: Buffer.from('different').toString('base64') };
      assert.throws(() => checkSignature(altered));
      writeFileSync(path, JSON.stringify(altered));
      assert.equal(spawnSync(process.execPath, [verifier, path]).status, 1);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
