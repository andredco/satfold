import { Buffer } from 'buffer';

export const MAX_ART_BYTES = 2 * 1024 * 1024;
export const MAX_METADATA_BYTES = 96 * 1024;
const encoder = new TextEncoder();
const metadataProgram = 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s';

export function publicUrl(input) {
  if (typeof input !== 'string' || input.length > 2048) throw Error('Enter a public HTTPS URL.');
  const source = input.startsWith('ipfs://')
    ? 'https://gateway.pinata.cloud/ipfs/' + input.slice(7).replace(/^ipfs\//, '')
    : input;
  let url;
  try {
    url = new URL(source);
  } catch {
    throw Error('Enter a public HTTPS URL.');
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    !host.includes('.') ||
    /(?:^|\.)(localhost|local|internal|test|invalid)$/.test(host) ||
    host.includes(':') ||
    /^(?:0\.|10\.|127\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|19[28]\.0\.|22[4-9]\.|23\d\.|24\d\.|25[0-5]\.)/.test(
      host,
    )
  )
    throw Error('Enter a public HTTPS URL.');
  return url.href;
}
// These legacy gateways now return a service-worker shell for content requests.
// A gateway substitution preserves the original content identifier and path.
function mediaUrl(input) {
  const url = new URL(publicUrl(input));
  if (
    ['ipfs.io', 'dweb.link'].includes(url.hostname) &&
    /^\/ipfs\/(?:Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{30,110})(?:\/|$)/.test(url.pathname)
  )
    url.hostname = 'gateway.pinata.cloud';
  return url.href;
}
export function imageType(bytes) {
  const v = Buffer.from(bytes);
  if (v.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (v[0] === 0xff && v[1] === 0xd8 && v[2] === 0xff) return 'image/jpeg';
  if (v.toString('ascii', 0, 4) === 'RIFF' && v.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  throw Error('Choose a PNG, JPEG or WebP image.');
}
export function makeMetadata({ name, symbol, website = '', description = '', image = '' }) {
  if (!name?.trim() || encoder.encode(name).length > 32 || !/^[A-Z0-9]{1,10}$/.test(symbol))
    throw Error('Use a name up to 32 UTF-8 bytes and a symbol of 1–10 letters or digits.');
  if (typeof description !== 'string' || description.length > 280)
    throw Error('Keep the description to 280 characters.');
  return {
    name,
    symbol,
    ...(description && { description }),
    ...(image && { image: publicUrl(image) }),
    ...(website && { external_url: publicUrl(website) }),
  };
}
export function metadataForLaunch(input) {
  const hosted = input.metadataUri?.trim();
  if (hosted) {
    const uri = publicUrl(hosted);
    if (encoder.encode(uri).length > 200) throw Error('The metadata URL must fit in 200 UTF-8 bytes.');
    return { uri, json: null };
  }
  const metadata = makeMetadata(input);
  if (!metadata.external_url && !metadata.image && !metadata.description) return { uri: '', json: null };
  const json = JSON.stringify(metadata);
  const uri = 'data:application/json,' + encodeURIComponent(json);
  return { uri: encoder.encode(uri).length <= 200 ? uri : null, json };
}
async function readBytes(uri, limit, signal) {
  const response = await fetch(mediaUrl(uri), {
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(16000)]) : AbortSignal.timeout(16000),
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    cache: 'no-store',
  });
  if (!response.ok || !response.body) throw Error('The public file could not be read.');
  const reader = response.body.getReader(),
    chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw Error('The public file exceeds the size limit.');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks, size);
}
export async function readLaunchMetadata(uri, { signal } = {}) {
  if (!uri) return null;
  const inline = 'data:application/json,';
  let json;
  if (uri.startsWith(inline)) {
    if (uri.length > 200) throw Error('Unexpected inline metadata length.');
    json = decodeURIComponent(uri.slice(inline.length));
  } else json = (await readBytes(uri, MAX_METADATA_BYTES, signal)).toString('utf8');
  const raw = JSON.parse(json);
  const text = (v, limit) => (typeof v === 'string' ? v.slice(0, limit) : '');
  const optionalUrl = (value, normalize = publicUrl) => {
    try {
      return value ? normalize(value) : '';
    } catch {
      return '';
    }
  };
  return {
    name: text(raw.name, 80),
    symbol: text(raw.symbol, 20),
    description: text(raw.description, 800),
    image: optionalUrl(raw.image, mediaUrl),
    website: optionalUrl(raw.external_url),
  };
}
export async function checkHostedMetadata(uri, fields, artwork, signal) {
  const checked = mediaUrl(uri);
  if (encoder.encode(checked).length > 200) throw Error('The metadata URL must fit in 200 UTF-8 bytes.');
  const doc = await readLaunchMetadata(checked, { signal });
  if (
    doc.name !== fields.name ||
    doc.symbol !== fields.symbol ||
    doc.description !== (fields.description || '') ||
    doc.website !== (fields.website ? publicUrl(fields.website) : '')
  )
    throw Error('The hosted name, symbol, description and website must match your preview.');
  if (artwork) {
    if (!doc.image) throw Error('Include the hosted image URL in your metadata.');
    const remote = await readBytes(doc.image, MAX_ART_BYTES, signal);
    imageType(remote);
    if (!remote.equals(Buffer.from(await artwork.arrayBuffer())))
      throw Error('The hosted image bytes differ from the selected artwork.');
  } else if (doc.image)
    throw Error('Choose the same artwork locally to preview and verify the hosted image.');
  return { uri: checked, image: doc.image };
}
export function decodeMetadataAccount(raw, mintBytes) {
  const data = Buffer.from(raw);
  if (data.length < 78 || data[0] !== 4 || !data.subarray(33, 65).equals(Buffer.from(mintBytes)))
    throw Error('Metaplex metadata differs from the selected mint.');
  let cursor = 65;
  function string(max) {
    if (cursor + 4 > data.length) throw Error('Incomplete metadata account.');
    const n = data.readUInt32LE(cursor);
    cursor += 4;
    if (n > max || cursor + n > data.length) throw Error('Invalid metadata field length.');
    const value = data
      .toString('utf8', cursor, cursor + n)
      .replace(/\0+$/, '')
      .trim();
    cursor += n;
    return value;
  }
  return { name: string(32), symbol: string(10), uri: string(200) };
}
export async function readTokenIdentity(mint, { signal } = {}) {
  const [{ PublicKey }, { mainnetConnection }] = await Promise.all([
    import('@solana/web3.js'),
    import('./meteora.mjs'),
  ]);
  const key = new PublicKey(mint),
    program = new PublicKey(metadataProgram);
  const [pda] = PublicKey.findProgramAddressSync(
    [Buffer.from('metadata'), program.toBuffer(), key.toBuffer()],
    program,
  );
  const conn = await mainnetConnection(undefined, signal);
  signal?.throwIfAborted();
  const { context, value } = await conn.getAccountInfoAndContext(pda, 'finalized');
  signal?.throwIfAborted();
  if (!value || value.executable || !value.owner.equals(program))
    throw Error('No finalized token metadata account was found.');
  const identity = decodeMetadataAccount(value.data, key.toBytes());
  const result = {
    mint,
    ...identity,
    image: '',
    website: '',
    description: '',
    metadataAccount: pda.toBase58(),
    slot: context.slot,
  };
  try {
    const doc = await readLaunchMetadata(identity.uri, { signal });
    if (doc) Object.assign(result, { image: doc.image, website: doc.website, description: doc.description });
  } catch (err) {
    signal?.throwIfAborted();
    result.mediaError = err.message;
  }
  return result;
}
