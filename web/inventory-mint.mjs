import { Buffer } from 'buffer';
import { Keypair } from '@solana/web3.js';
import { validFundingId } from '../mainnet/creator-first-buy.mjs';

let open;
function database() {
  return (open ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('satfold-inventory-mints', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('mints');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}
async function transact(id, mutate) {
  if (!validFundingId(id)) throw Error('Invalid inventory draft ID.');
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('mints', mutate ? 'readwrite' : 'readonly'),
      store = tx.objectStore('mints');
    let result;
    const req = store.get(id);
    req.onsuccess = () => {
      try {
        result = mutate ? mutate(req.result) : req.result;
        if (mutate) store.put(result, id);
      } catch (e) {
        tx.abort();
        reject(e);
      }
    };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || Error('Inventory key storage interrupted.'));
  });
}
export async function reserveMint(id, backup = null) {
  let signer;
  if (backup) {
    if (
      backup.format !== 'satfold/private-future-mint/1' ||
      backup.fundingId !== id ||
      typeof backup.secretKey !== 'string' ||
      backup.secretKey.length !== 88
    )
      throw Error('Import the private future-mint backup for this draft ID.');
    signer = Keypair.fromSecretKey(Buffer.from(backup.secretKey, 'base64'));
    if (signer.publicKey.toBase58() !== backup.mint)
      throw Error('The private mint backup differs from its advertised public key.');
  }
  const current = await transact(id);
  if (current) {
    if (signer && current.mint !== backup.mint)
      throw Error('This draft already has a different reserved mint.');
    return current;
  }
  signer ??= Keypair.generate();
  const encryptionKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
  const iv = crypto.getRandomValues(new Uint8Array(12)),
    mint = signer.publicKey.toBase58();
  const secret = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(id + mint) },
    encryptionKey,
    signer.secretKey,
  );
  return transact(id, (old) => {
    if (old && backup && old.mint !== mint) throw Error('A different mint was reserved for this draft.');
    return old ?? { mint, encryptionKey, iv, secret, controller: '', outpoint: '', backedUp: false };
  });
}
export async function getInventorySigner(id, expectedMint) {
  const record = await transact(id);
  if (!record || record.mint !== expectedMint)
    throw Error('Restore the original future-mint backup before launching.');
  const secret = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: record.iv, additionalData: new TextEncoder().encode(id + record.mint) },
    record.encryptionKey,
    record.secret,
  );
  const signer = Keypair.fromSecretKey(new Uint8Array(secret));
  if (signer.publicKey.toBase58() !== expectedMint)
    throw Error('Stored mint key differs from its inventory anchor.');
  return signer;
}
export async function mintBackup(id, mint) {
  const signer = await getInventorySigner(id, mint);
  return {
    format: 'satfold/private-future-mint/1',
    fundingId: id,
    mint,
    secretKey: Buffer.from(signer.secretKey).toString('base64'),
  };
}
export function saveInventorySetup(id, mint, fields) {
  return transact(id, (record) => {
    if (!record || record.mint !== mint) throw Error('The reserved mint changed.');
    return {
      ...record,
      ...Object.fromEntries(
        Object.entries(fields).filter(([k]) => ['controller', 'outpoint', 'backedUp'].includes(k)),
      ),
    };
  });
}
export function loadInventorySetup(id) {
  return transact(id);
}
