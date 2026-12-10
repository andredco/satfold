import { sha256 } from '@noble/hashes/sha2.js';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { Buffer } from 'buffer';

const pemPrefix = Buffer.from('3034020100300b060960864801650304031104228020', 'hex');
const spkiPrefix = Buffer.from('30820532300b06096086480165030403110382052100', 'hex');
export const sha256Hex = (bytes) => Buffer.from(sha256(bytes)).toString('hex');
export function isMlDsa44Key(der) {
  return (
    der.length === spkiPrefix.length + 1312 &&
    Buffer.from(der.subarray(0, spkiPrefix.length)).equals(spkiPrefix)
  );
}
export function verifyMlDsa44(der, message, signature) {
  return isMlDsa44Key(der) && ml_dsa44.verify(signature, message, der.subarray(spkiPrefix.length));
}

export function ownerKeyDer(raw) {
  if (raw.length !== 1312) throw Error('Invalid ML-DSA-44 public key.');
  return Buffer.concat([spkiPrefix, raw]);
}

export function createOwnerKey() {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  let secret;
  try {
    const pair = ml_dsa44.keygen(seed);
    secret = pair.secretKey;
    const der = ownerKeyDer(pair.publicKey);
    const backup = Buffer.concat([pemPrefix, seed])
      .toString('base64')
      .match(/.{1,64}/g)
      .join('\n');
    return {
      owner: der.toString('base64'),
      ownerBackup: '-----BEGIN PRIVATE KEY-----\n' + backup + '\n-----END PRIVATE KEY-----\n',
      ownerFingerprint: sha256Hex(der),
    };
  } finally {
    secret?.fill(0);
    seed.fill(0);
  }
}

export function signOwnerMessage(ownerBackup, message, expectedOwner) {
  const pem = /^-----BEGIN PRIVATE KEY-----\n([a-zA-Z0-9+/=\n]+)\n-----END PRIVATE KEY-----\n?$/.exec(
    ownerBackup,
  );
  if (!pem || pem[1].length >= 100) throw Error('Expected the local ML-DSA ownership key.');
  const encoded = pem[1].replaceAll('\n', '');
  const der = Buffer.from(encoded, 'base64');
  let secret;
  try {
    if (
      der.toString('base64') !== encoded ||
      der.length !== pemPrefix.length + 32 ||
      !der.subarray(0, pemPrefix.length).equals(pemPrefix)
    )
      throw Error('Invalid ML-DSA private key format.');
    const pair = ml_dsa44.keygen(der.subarray(pemPrefix.length));
    secret = pair.secretKey;
    if (expectedOwner && ownerKeyDer(pair.publicKey).toString('base64') !== expectedOwner)
      throw Error('This ownership key does not match the Bitcoin genesis.');
    return Buffer.from(ml_dsa44.sign(message, secret));
  } finally {
    secret?.fill(0);
    der.fill(0);
  }
}
