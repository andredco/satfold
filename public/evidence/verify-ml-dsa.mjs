// Run with Node.js 26 or newer: node verify-ml-dsa.mjs satfold-signature.json
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';

try {
  const proof = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  assert.ok(['kilnmark/signature-proof/1', 'satfold/signature-proof/2'].includes(proof.format));
  assert.equal(proof.algorithm, 'ML-DSA-44');
  assert.equal(proof.context, '');
  function decode(field) {
    assert.equal(typeof proof[field], 'string');
    const bytes = Buffer.from(proof[field], 'base64');
    assert.ok(bytes.length && bytes.toString('base64') === proof[field], 'Invalid ' + field);
    return bytes;
  }
  const der = decode('publicKeySpkiBase64');
  const key = createPublicKey({ key: der, format: 'der', type: 'spki' });
  assert.equal(key.asymmetricKeyType, 'ml-dsa-44');
  assert.deepEqual(key.export({ format: 'der', type: 'spki' }), der);
  const message = decode('messageBase64');
  const signature = decode('signatureBase64');
  assert.equal(signature.length, 2420);
  assert.ok(verify(null, message, key, signature), 'Original message rejected');
  const altered = Buffer.from(message);
  altered[altered.length - 1] ^= 1;
  assert.ok(!verify(null, altered, key, signature), 'Modified message accepted');
  console.log('ML-DSA-44 signature verified. One-bit change rejected.');
  console.log('Public key SHA-256:', createHash('sha256').update(der).digest('hex'));
  console.log('Signed message SHA-256:', createHash('sha256').update(message).digest('hex'));
} catch (error) {
  console.error(error.message || 'Could not verify this proof.');
  process.exitCode = 1;
}
