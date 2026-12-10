import { Buffer } from 'node:buffer';
import { imageType, makeMetadata, MAX_ART_BYTES, publicUrl } from '../mainnet/token-metadata.mjs';
import { markerFile, nodeReady, rpc, rpcOrigin, selectedNode } from './artwork-node.mjs';

const route = '/api/mainnet/token-media';
const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
const cidPattern = /^(?:b[a-z2-7]{30,110}|Qm[1-9A-HJ-NP-Za-km-z]{44})$/;
const error = (status, message) => Object.assign(Error(message), { status });
function send(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}
async function payload(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json')
    throw error(415, 'Use a JSON media request.');
  let size = 0;
  const chunks = [];
  for await (const part of req) {
    size += part.length;
    if (size > Math.ceil((MAX_ART_BYTES * 4) / 3) + 10000) throw error(413, 'Artwork exceeds 2 MB.');
    chunks.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw error(400, 'Invalid media request.');
  }
}
async function pin(file, name, environment, request) {
  const data = new FormData();
  data.append('file', file, name);
  let url,
    headers = {},
    service;
  if (environment.SATFOLD_PINATA_JWT) {
    service = 'Pinata';
    url = 'https://uploads.pinata.cloud/v3/files';
    data.append('network', 'public');
    data.append('cid_version', 'v1');
    headers.Authorization = 'Bearer ' + environment.SATFOLD_PINATA_JWT;
  } else {
    service = 'Kubo';
    const api = new URL(environment.SATFOLD_KUBO_API);
    if (
      !loopback.has(api.hostname) ||
      !['http:', 'https:'].includes(api.protocol) ||
      api.username ||
      api.password
    )
      throw error(503, 'Set SATFOLD_KUBO_API to your loopback Kubo RPC.');
    url = new URL('/api/v0/add?pin=true&cid-version=1&wrap-with-directory=false', api);
  }
  let result;
  try {
    const response = await request(url, {
      method: 'POST',
      headers,
      body: data,
      redirect: 'error',
      signal: AbortSignal.timeout(35000),
    });
    if (!response.ok) throw Error();
    result = await response.json();
  } catch {
    throw error(502, service + ' did not confirm the upload. Your local draft is still available.');
  }
  const cid = service === 'Pinata' ? result.data?.cid : result.Hash;
  if (!cidPattern.test(cid)) throw error(502, 'Publishing service returned an invalid IPFS identifier.');
  return cid;
}
export function createTokenMedia(
  environment = process.env,
  request = fetch,
  marker = environment === process.env ? markerFile : null,
) {
  let active = 0;
  return async (req, res, next) => {
    if (req.url?.split('?')[0] !== route) return next?.();
    try {
      const url = new URL(req.url, 'http://' + req.headers.host);
      if (!loopback.has(url.hostname) || (req.headers.origin && req.headers.origin !== url.origin))
        throw error(403, 'Use this local launchpad.');
      let settings = environment;
      let managed = null;
      if (marker && !environment.SATFOLD_PINATA_JWT && !environment.SATFOLD_KUBO_API) {
        const node = await selectedNode(marker);
        if (await nodeReady(node, request)) {
          managed = node;
          settings = { ...environment, SATFOLD_KUBO_API: rpcOrigin(node) };
        }
      }
      const service = settings.SATFOLD_PINATA_JWT ? 'Pinata' : settings.SATFOLD_KUBO_API ? 'Kubo' : null;
      if (req.method === 'GET') return send(res, 200, { enabled: !!service, service });
      if (req.method !== 'POST') throw error(405, 'Use POST to publish artwork.');
      if (req.headers.origin !== url.origin) throw error(403, 'Publishing needs the same localhost origin.');
      if (!service)
        throw error(503, 'Connect a Pinata account or local Kubo node, or supply public metadata.');
      if (active >= 2) throw error(429, 'Another upload is in progress. Try again shortly.');
      active++;
      try {
        const input = await payload(req);
        if (!input || typeof input !== 'object') throw error(400, 'Invalid media request.');
        const { name, symbol, description, website } = input;
        const metadata = makeMetadata({ name, symbol, description, website });
        if (managed) {
          let available;
          try {
            const { RepoSize, StorageMax } = await (await rpc(managed, 'repo/stat', request)).json();
            available = Number(StorageMax) - Number(RepoSize);
          } catch {
            throw error(503, 'Could not check the artwork store. Try again after restarting the local node.');
          }
          // Leave room for both concurrent uploads and IPFS block/index overhead.
          if (!Number.isFinite(available) || available < 6 * MAX_ART_BYTES)
            throw error(
              507,
              'The project artwork store is full. Use another pinning service or public hosting.',
            );
        }
        const gateway = publicUrl(environment.SATFOLD_IPFS_GATEWAY || 'https://gateway.pinata.cloud').replace(
          /\/$/,
          '',
        );
        const gatewayUrl = (cid) => gateway + '/ipfs/' + cid;
        let imageCid = null;
        if (input.artwork !== null && input.artwork !== undefined) {
          if (typeof input.artwork !== 'string' || !input.artwork.length)
            throw error(400, 'Invalid artwork bytes.');
          const bytes = Buffer.from(input.artwork, 'base64');
          if (bytes.length > MAX_ART_BYTES || bytes.toString('base64') !== input.artwork)
            throw error(400, 'Invalid artwork bytes.');
          const type = imageType(bytes);
          imageCid = await pin(new Blob([bytes], { type }), symbol + '.' + type.slice(6), settings, request);
          metadata.image = gatewayUrl(imageCid);
        }
        const metadataCid = await pin(
          new Blob([JSON.stringify(metadata)], { type: 'application/json' }),
          symbol + '.json',
          settings,
          request,
        );
        const uri = gatewayUrl(metadataCid);
        if (Buffer.byteLength(uri) > 200)
          throw error(503, 'The configured gateway URL exceeds 200 bytes. Use a shorter gateway domain.');
        return send(res, 201, { uri, image: metadata.image || '', metadataCid, imageCid });
      } finally {
        active--;
      }
    } catch (err) {
      return send(res, err.status || 400, { error: err.message || 'Artwork could not be published.' });
    }
  };
}
