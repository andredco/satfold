// A private loopback listener for the TLS proxy. No issuer, wallet, media or static file handlers.
import { createServer } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createBitcoinOrders } from './bitcoin-orders.mjs';
import { createLaunchDirectory } from './launch-directory.mjs';
import { releaseService, sharedRequest, serviceError } from './shared-origin.mjs';
import { MAINNET_TEMPLATE, getMainnetTemplates, readConfigProof } from '../mainnet/meteora.mjs';
import { checkReleasePin } from '../mainnet/release-pin.mjs';

export async function verifiedReleasePins(pins, read = readConfigProof) {
  const result = [];
  for (const pin of pins) {
    if (pin.feeBps == null) continue;
    const proof = await read(pin.config, { signal: AbortSignal.timeout(15000) });
    if (checkReleasePin(pin, proof) === 'launchable') result.push(pin);
  }
  return result;
}

const respond = (res, status, body) => {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(body));
};
export function createSharedService({ origin, root, pins, inspect }) {
  const service = releaseService(origin, pins);
  const directory = createLaunchDirectory(root, inspect, service);
  const orders = createBitcoinOrders(root, { service, requireNative: directory.requireNative });
  let minute = 0,
    writes = 0;
  const server = createServer(
    { requestTimeout: 120000, headersTimeout: 10000, maxHeaderSize: 8192 },
    async (req, res) => {
      try {
        const path = req.url?.split('?')[0];
        if (path === '/api/mainnet/shared-status' && req.method === 'GET') {
          const access = sharedRequest(req, service);
          return respond(res, 200, {
            origin: service.origin,
            scope: 'release',
            feeTiers: access.pins.length,
            directory: true,
            bitcoinOrders: true,
          });
        }
        if (
          !['/api/mainnet/launches', '/api/mainnet/launches/query', '/api/mainnet/bitcoin-orders'].includes(
            path,
          )
        )
          throw serviceError(404, 'Unknown shared service route.');
        if (req.method === 'POST' && path !== '/api/mainnet/launches/query') {
          sharedRequest(req, service);
          const period = Math.floor(Date.now() / 60000);
          if (period !== minute) {
            minute = period;
            writes = 0;
          }
          if (++writes > 120)
            throw serviceError(429, 'The shared service write limit has been reached. Retry in a minute.');
        }
        if (path === '/api/mainnet/bitcoin-orders') return await orders(req, res);
        return await directory(req, res);
      } catch (error) {
        return respond(res, error.status || 500, {
          error: error.status ? error.message : 'Shared service unavailable.',
        });
      }
    },
  );
  server.maxConnections = 80;
  server.once('close', () => {
    orders.close();
    directory.close();
  });
  return server;
}

async function start() {
  const origin = process.env.SATFOLD_PUBLIC_ORIGIN;
  const root = resolve(
    process.env.SATFOLD_PUBLIC_DATA ||
      fileURLToPath(new URL('../.kilnmark/public-mainnet/', import.meta.url)),
  );
  const port = Number(process.env.SATFOLD_SHARED_PORT || 4175);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw Error('Invalid SATFOLD_SHARED_PORT.');
  let approved = [],
    refreshing = false,
    checkedAt = 0;
  const server = createSharedService({
    origin,
    root,
    pins: () => (Date.now() - checkedAt < 10 * 60_000 ? approved : []),
  });
  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    try {
      approved = await verifiedReleasePins(MAINNET_TEMPLATE ? getMainnetTemplates() : []);
      checkedAt = Date.now();
    } catch (error) {
      approved = [];
      console.error('Release verification incomplete.', error.message);
    } finally {
      refreshing = false;
    }
  }
  await refresh();
  const timer = setInterval(refresh, 5 * 60_000);
  timer.unref();
  server.once('close', () => clearInterval(timer));
  server.listen(port, '127.0.0.1', () =>
    console.log(
      'Satfold shared service listening on loopback port ' +
        port +
        ' for ' +
        origin +
        ' with ' +
        approved.length +
        ' activated fee tiers.',
    ),
  );
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => server.close());
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  start().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
