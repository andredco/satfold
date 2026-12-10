import { Buffer } from 'buffer';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { isMlDsa44Key, ownerKeyDer, sha256Hex, verifyMlDsa44 } from '../client/crypto-browser.mjs';
import { transferBytes, validateShape } from '../protocol/index.mjs';

export const replayDigest = '00235a384a1f12f988872d0f660cae7962ba466b48402eb116b7fd0206310d91';

function evidence(publicKey, message, signature) {
  return {
    format: 'kilnmark/signature-proof/1',
    algorithm: 'ML-DSA-44',
    context: '',
    publicKeySpkiBase64: publicKey.toString('base64'),
    messageBase64: message.toString('base64'),
    signatureBase64: Buffer.from(signature).toString('base64'),
  };
}

// The signature is checked over the same canonical bytes as the transfer ledger.
export function archivedSignature(bytes) {
  if (sha256Hex(bytes) !== replayDigest)
    throw Error('The reference archive digest differs from its published timestamp.');
  const { events } = JSON.parse(Buffer.from(bytes).toString('utf8'));
  const { event, inscription } = events.find((row) => row.event.op === 'transfer');
  validateShape(event);
  const proof = evidence(
    Buffer.from(event.owner, 'base64'),
    transferBytes(event),
    Buffer.from(event.signature, 'base64'),
  );
  return { proof, inscription };
}

// Domain separation and the nonce keep demonstrations distinct from spend authorizations.
export function signChallenge(text) {
  if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > 512)
    throw Error('Enter a challenge between 1 and 512 UTF-8 bytes.');
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('hex');
  const message = Buffer.from(JSON.stringify({ domain: 'satfold/local-challenge/1', nonce, text }));
  const { secretKey, publicKey } = ml_dsa44.keygen();
  try {
    return { ...evidence(ownerKeyDer(publicKey), message, ml_dsa44.sign(message, secretKey)), format: 'satfold/signature-proof/2' };
  } finally {
    secretKey.fill(0);
  }
}

export function checkSignature(proof) {
  if (!['satfold/signature-proof/2', 'kilnmark/signature-proof/1'].includes(proof?.format) ||
      proof.algorithm !== 'ML-DSA-44' || proof.context !== '') throw Error('Unknown signature proof format.');
  for (const field of ['publicKeySpkiBase64','messageBase64','signatureBase64']) {
    const encoded = proof[field];
    if (typeof encoded !== 'string' || encoded.length > 64000 || !encoded.length ||
        Buffer.from(encoded, 'base64').toString('base64') !== encoded) throw Error('Invalid signature proof encoding.');
  }
  const key = Buffer.from(proof.publicKeySpkiBase64, 'base64');
  const original = Buffer.from(proof.messageBase64, 'base64');
  const signature = Buffer.from(proof.signatureBase64, 'base64');
  if (!original.length || signature.length !== 2420 || !isMlDsa44Key(key))
    throw Error('Invalid signature proof data.');
  const altered = Buffer.from(original);
  altered[altered.length - 1] ^= 1;
  if (!verifyMlDsa44(key, original, signature))
    throw Error('The original message failed signature verification.');
  if (verifyMlDsa44(key, altered, signature))
    throw Error('The modified message unexpectedly passed verification.');
  return {
    fingerprint: sha256Hex(key),
    messageDigest: sha256Hex(original),
    signatureLength: signature.length,
  };
}
