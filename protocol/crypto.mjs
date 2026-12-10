import { createHash, createPublicKey, verify } from 'node:crypto';

export function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function isMlDsa44Key(der) {
  try {
    const key = createPublicKey({ key: der, format: 'der', type: 'spki' });
    return key.asymmetricKeyType === 'ml-dsa-44' && key.export({ format: 'der', type: 'spki' }).equals(der);
  } catch {
    return false;
  }
}

export function verifyMlDsa44(der, message, signature) {
  const key = createPublicKey({ key: der, format: 'der', type: 'spki' });
  return verify(null, message, key, signature);
}
