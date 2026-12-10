import { Buffer } from 'buffer';
import { firstBuyUnits, formatFirstBuy, validFundingId } from '../mainnet/creator-first-buy.mjs';
import { imageType, makeMetadata, MAX_ART_BYTES } from '../mainnet/token-metadata.mjs';

export const blankLaunch = Object.freeze({
  name: '',
  symbol: '',
  website: '',
  description: '',
  fundingId: '',
  inventoryEnabled: true,
  firstBuySol: '',
  firstBuyWbtc: '',
  feeBps: 100,
});
export function checkedCreatorTerms(pin, proof) {
  if (
    !proof ||
    proof.config !== pin.config ||
    proof.configHash !== pin.configHash ||
    proof.feeBps !== pin.feeBps
  )
    throw Error('The live configuration does not match the selected fee preset.');
  const share = proof.creatorTradingFeePercentage;
  const lamports = proof.poolCreationFeeLamports;
  if (
    !Number.isInteger(share) ||
    share < 0 ||
    share > 100 ||
    typeof lamports !== 'string' ||
    !/^\d+$/.test(lamports) ||
    !Number.isSafeInteger(proof.slot) ||
    proof.slot <= 0
  )
    throw Error('The mainnet configuration returned incomplete fee terms.');
  return { share, lamports, slot: proof.slot };
}
export function checkedFields(fields) {
  const cleaned = {
    name: fields.name.trim(),
    symbol: fields.symbol.trim().toUpperCase(),
    website: fields.website.trim(),
    description: fields.description.trim(),
    fundingId: validFundingId(fields.fundingId) ? fields.fundingId : crypto.randomUUID(),
    inventoryEnabled: fields.inventoryEnabled === true,
    firstBuySol: fields.firstBuySol?.trim() || '0',
    firstBuyWbtc: fields.firstBuyWbtc?.trim() || '0',
    feeBps: Number(fields.feeBps),
  };
  makeMetadata(cleaned);
  if (!Number.isInteger(cleaned.feeBps) || cleaned.feeBps < 25 || cleaned.feeBps > 300)
    throw Error('Choose a trading fee between 0.25% and 3.00%.');
  const sol = firstBuyUnits(cleaned.firstBuySol, 9, 'SOL');
  const wbtc = firstBuyUnits(cleaned.firstBuyWbtc, 8, 'WBTC');
  if (sol > 0n && wbtc > 0n) throw Error('Choose one funding currency for this first buy.');
  cleaned.firstBuySol = formatFirstBuy(sol, 9);
  cleaned.firstBuyWbtc = formatFirstBuy(wbtc, 8);
  return cleaned;
}
export async function checkedArtwork(file) {
  if (!(file instanceof Blob) || !file.size || file.size > MAX_ART_BYTES)
    throw Error('Choose an image up to 2 MB.');
  const type = imageType(await file.slice(0, 16).arrayBuffer());
  const blob = new Blob([file], { type });
  const bitmap = await createImageBitmap(blob).catch(() => {
    throw Error('The image could not be decoded. Choose a PNG, JPEG or WebP file.');
  });
  const { width, height } = bitmap;
  bitmap.close();
  if (!width || !height || width > 8192 || height > 8192)
    throw Error('Use artwork up to 8192 pixels on each side.');
  return new File([blob], (file.name || 'artwork').slice(0, 150), { type });
}
export async function artworkBase64(file) {
  return file ? Buffer.from(await file.arrayBuffer()).toString('base64') : null;
}
export function downloadFile(name, body, type) {
  const blob =
    body instanceof Blob
      ? body
      : new Blob([typeof body === 'string' ? body : JSON.stringify(body, null, 2)], {
          type: type || 'application/json',
        });
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
export async function restoreExport(file) {
  if (!file || file.size > MAX_ART_BYTES * 1.5 + 20000) throw Error('Choose a launch draft under 3.1 MB.');
  const data = JSON.parse(await file.text());
  if (data.stage !== 'unsigned-draft' || data.network !== 'mainnet')
    throw Error('Choose an unsigned mainnet launch draft.');
  const fields = checkedFields({
    ...Object.fromEntries(Object.entries(blankLaunch).map(([k, d]) => [k, data[k] ?? d])),
    inventoryEnabled: data.inventoryEnabled === true,
  });
  let art = null;
  if (data.artwork?.base64) {
    const bytes = Buffer.from(data.artwork.base64, 'base64');
    if (bytes.toString('base64') !== data.artwork.base64) throw Error('The saved artwork bytes are invalid.');
    art = await checkedArtwork(new File([bytes], data.artwork.name || 'artwork', { type: imageType(bytes) }));
  }
  return { fields, art, uri: typeof data.metadataUri === 'string' ? data.metadataUri : '' };
}
let opening;
function storage() {
  if (!opening)
    opening = new Promise((resolve, reject) => {
      const req = indexedDB.open('satfold-creator-studio', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('draft');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  return opening;
}
export async function storedDraft(value) {
  const db = await storage();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('draft', value ? 'readwrite' : 'readonly');
    const store = tx.objectStore('draft');
    const op = value ? store.put(value, 'creator') : store.get('creator');
    tx.oncomplete = () => resolve(op.result);
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
}
