import { Buffer } from 'buffer';
import bs58 from 'bs58';
import { PublicKey, VersionedTransaction } from '@solana/web3.js';
import { sha256Hex, verifyMlDsa44, signOwnerMessage } from '../client/crypto-browser.mjs';

import { ATTESTED_PROFILE, isAttestedProfile } from './preset.mjs';

function demand(ok, detail) {
  if (!ok) throw Error(detail);
}
function statement(manifestDigest, signature, solanaWireDigest, protocol) {
  demand(isAttestedProfile(protocol),'Unsupported signature domain.');
  const purpose = protocol+'/authorize-genesis';
  demand(
    typeof manifestDigest === 'string' &&
      typeof solanaWireDigest === 'string' &&
      /^[a-f0-9]{64}$/.test(manifestDigest) &&
      /^[a-f0-9]{64}$/.test(solanaWireDigest),
    'Invalid genesis or transaction digest.',
  );
  const id = bs58.decode(signature);
  demand(id.length === 64 && bs58.encode(id) === signature, 'Invalid Solana transaction signature.');
  return Buffer.from([purpose, manifestDigest, signature, solanaWireDigest].join('\n'), 'utf8');
}
export function checkWireBinding(wire, signature, expectedDigest) {
  demand(
    wire instanceof Uint8Array && wire.length <= 1232 && wire.length > 65,
    'Invalid Solana transaction wire length.',
  );
  // A standard-sized Solana packet can have fewer than 128 signatures, so its shortvec prefix is a single byte.
  demand(
    wire[0] >= 1 && wire[0] * 64 + 1 < wire.length && bs58.encode(wire.subarray(1, 65)) === signature,
    'Signed Solana bytes identify a different transaction.',
  );
  demand(
    sha256Hex(wire) === expectedDigest,
    'Signed Solana transaction bytes differ from the ML-DSA authorization.',
  );
}
// Compare the raw and parsed RPC views of the same finalized transaction, including v0 lookup keys.
// Solana still supplies the finalized execution metadata and the resolved lookup-table accounts.
export async function verifyFinalizedLaunchWire(raw, parsed, signature, expectedDigest) {
  demand(
    raw?.slot === parsed?.slot &&
      raw.meta?.err === null &&
      parsed.meta?.err === null &&
      Array.isArray(raw.transaction) &&
      raw.transaction[1] === 'base64' &&
      typeof raw.transaction[0] === 'string' &&
      raw.transaction[0].length <= 1644,
    'Invalid finalized Solana transaction encoding.',
  );
  const bytes = Buffer.from(raw.transaction[0], 'base64');
  demand(bytes.toString('base64') === raw.transaction[0], 'Non-canonical Solana transaction encoding.');
  checkWireBinding(bytes, signature, expectedDigest);
  const tx = VersionedTransaction.deserialize(bytes);
  demand(Buffer.from(tx.serialize()).equals(bytes), 'Solana wire data does not round-trip.');
  const message = tx.message,
    parsedTx = parsed.transaction;
  demand(
    Array.isArray(parsedTx.signatures) &&
      tx.signatures.length === message.header.numRequiredSignatures &&
      tx.signatures.length === parsedTx.signatures.length &&
      tx.signatures.every((sig, i) => bs58.encode(sig) === parsedTx.signatures[i]),
    'Finalized Solana transaction signatures differ from its parsed execution.',
  );
  const lookups = raw.meta.loadedAddresses;
  const accountKeys = message.getAccountKeys(
    lookups
      ? {
          accountKeysFromLookups: {
            writable: lookups.writable.map((key) => new PublicKey(key)),
            readonly: lookups.readonly.map((key) => new PublicKey(key)),
          },
        }
      : {},
  );
  const keys = parsedTx.message.accountKeys;
  demand(
    accountKeys.length === keys.length &&
      keys.every(
        (k, i) => k.pubkey === accountKeys.get(i)?.toBase58() && k.signer === message.isAccountSigner(i),
      ),
    'Finalized Solana account keys or signers differ from parsed execution.',
  );
  const instructions = parsedTx.message.instructions,
    compiled = message.compiledInstructions;
  demand(
    compiled.length === instructions.length &&
      compiled.every((ix, i) => {
        const p = instructions[i];
        if (p.programId !== accountKeys.get(ix.programIdIndex)?.toBase58()) return false;
        if (p.programId === 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')
          return new TextDecoder('utf-8', { fatal: true }).decode(ix.data) === p.parsed;
        if (p.data === undefined) return true;
        return (
          bs58.encode(ix.data) === p.data &&
          p.accounts?.length === ix.accountKeyIndexes.length &&
          ix.accountKeyIndexes.every((n, j) => accountKeys.get(n)?.toBase58() === p.accounts[j])
        );
      }),
    'Finalized Solana instructions differ from parsed execution.',
  );
  const serialized = message.serialize();
  const signaturesOk = await Promise.all(
    tx.signatures.map(async (sig, i) => {
      const key = await crypto.subtle.importKey(
        'raw',
        message.staticAccountKeys[i].toBytes(),
        'Ed25519',
        false,
        ['verify'],
      );
      return crypto.subtle.verify('Ed25519', key, sig, serialized);
    }),
  );
  demand(signaturesOk.every(Boolean), 'Invalid Ed25519 signature on finalized Solana wire.');
}

export function signGenesisAuthorization(ownerBackup, manifestDigest, signature, wire, protocol=ATTESTED_PROFILE) {
  const solanaWireDigest = sha256Hex(wire);
  checkWireBinding(wire, signature, solanaWireDigest);
  const message = statement(manifestDigest, signature, solanaWireDigest, protocol);
  return { solanaWireDigest, ownerSig: signOwnerMessage(ownerBackup, message).toString('base64') };
}
export function verifyGenesisAuthorization(owner, manifestDigest, signature, authorization, protocol=ATTESTED_PROFILE) {
  demand(
    typeof authorization?.ownerSig === 'string' && authorization.ownerSig.length === 3228,
    'Missing or malformed ML-DSA-44 genesis signature.',
  );
  const { solanaWireDigest, ownerSig } = authorization;
  const message = statement(manifestDigest, signature, solanaWireDigest, protocol);
  const key = Buffer.from(owner, 'base64'),
    sig = Buffer.from(ownerSig, 'base64');
  demand(
    sig.length === 2420 && sig.toString('base64') === ownerSig && verifyMlDsa44(key, message, sig),
    'ML-DSA-44 genesis authorization failed.',
  );
  return {
    algorithm: 'ML-DSA-44',
    status: 'verified',
    ownerFingerprint: sha256Hex(key),
    manifestDigest,
    solanaWireDigest,
    signatureBytes: sig.length,
    messageDigest: sha256Hex(message),
    proof: {
      format: 'satfold/signature-proof/2',
      algorithm: 'ML-DSA-44',
      context: '',
      publicKeySpkiBase64: owner,
      messageBase64: message.toString('base64'),
      signatureBase64: ownerSig,
    },
  };
}
