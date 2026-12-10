import http from 'node:http';
import { createTokenMedia } from './token-media.mjs';
import { createBitcoinOrders } from './bitcoin-orders.mjs';
import { createLaunchDirectory } from './launch-directory.mjs';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verifyRecords, verifyCheckpoint } from '../client/verify.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const serveTokenMedia = createTokenMedia();
const serveDirectory = createLaunchDirectory(join(root, '.kilnmark', 'mainnet-launches'));
const serveBitcoinOrders = createBitcoinOrders(join(root, '.kilnmark', 'mainnet-launches'));
const jobs = resolve(process.env.KILNMARK_JOBS || join(root, '.kilnmark', 'issues'));
await mkdir(jobs, { recursive: true, mode: 0o700 });
const ref = join(root, 'public', 'evidence');
const stateFile = (id) => join(jobs, id, 'status.json');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));
const evidenceDirectory = (id) => (id === 'reference' ? ref : join(jobs, id, 'evidence'));
function httpError(status, message) {
  return Object.assign(Error(message), { status });
}
const types = {
  '.json': 'application/json',
  '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain',
  '.ico': 'image/x-icon',
  '.ots': 'application/octet-stream',
};
const emit = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};
async function storeStatus(status) {
  const path = stateFile(status.id);
  await writeFile(path + '.part', JSON.stringify(status), 'utf8');
  await rename(path + '.part', path);
}
for (const job of await readdir(jobs)) {
  if (!uuid.test(job)) continue;
  const previous = await readJson(stateFile(job)).catch(() => null);
  if (previous?.status === 'running')
    await storeStatus({
      ...previous,
      status: 'failed',
      error: 'Local issuer was interrupted. Inspect this job before issuing another asset.',
    });
}
let current;
async function issue(input, res) {
  if (current)
    throw httpError(409, 'The local issuer is finishing another launch. Try again when it completes.');
  if (
    typeof input?.symbol !== 'string' ||
    typeof input?.name !== 'string' ||
    !input.name.trim().length ||
    input.name.length > 40 ||
    Buffer.byteLength(input.name) > 64 ||
    /[\0-\x1f\x7f]/.test(input.name) ||
    !/^[A-Z][A-Z0-9]{0,9}$/.test(input.symbol)
  )
    throw httpError(400, 'Enter a name and a ticker of up to 10 uppercase letters or digits.');
  for (const key of ['totalSupply', 'bitcoinAllocation'])
    if (
      typeof input[key] !== 'string' ||
      !/^(0|[1-9]\d{0,15})$/.test(input[key]) ||
      BigInt(input[key]) > BigInt(Number.MAX_SAFE_INTEGER)
    )
      throw httpError(400, 'Supply must be an exact, non-negative whole number.');
  if (BigInt(input.bitcoinAllocation) >= BigInt(input.totalSupply))
    throw httpError(400, 'The Solana allocation must be positive.');
  const id = randomUUID(),
    status = { id, status: 'running' };
  current = id;
  try {
    const directory = join(jobs, id);
    await mkdir(directory, { mode: 0o700 });
    const request = join(directory, 'request.json');
    await writeFile(
      request,
      JSON.stringify({
        name: input.name.trim(),
        symbol: input.symbol,
        totalSupply: input.totalSupply,
        bitcoinAllocation: input.bitcoinAllocation,
      }),
    );
    await storeStatus(status);
    const child = spawn(
      process.execPath,
      [
        'demo/issue.mjs',
        '--request',
        request,
        '--out',
        evidenceDirectory(id),
        '--base',
        '/evidence/local/' + id,
      ],
      { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let diagnostic = '';
    child.stderr.on('data', (chunk) => {
      diagnostic = (diagnostic + chunk.toString()).slice(-2000);
    });
    const finished = async (error) => {
      try {
        if (error) console.error('Issue failed', id, diagnostic || error.message);
        await storeStatus(
          error
            ? {
                id,
                status: 'failed',
                error: 'Could not finish this local issue. Check the server terminal and local chains.',
              }
            : { id, status: 'complete', summaryUrl: '/evidence/local/' + id + '/summary.json' },
        );
      } finally {
        current = undefined;
      }
    };
    child.on('error', (error) => void finished(error));
    child.once('close', (code) => void finished(code === 0 ? null : Error('Exit ' + code)));
    emit(res, 202, status);
  } catch (e) {
    current = undefined;
    throw e;
  }
}
async function body(req) {
  if (!req.headers['content-type']?.startsWith('application/json'))
    throw httpError(415, 'Send a JSON request.');
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 8192) throw httpError(413, 'Request exceeds the size limit.');
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw httpError(400, 'Invalid JSON.');
  }
}
async function serve(res, path) {
  const content = await readFile(path);
  res.writeHead(200, {
    'Content-Type': types[extname(path)] || 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(content);
}
async function chainsReady() {
  try {
    const [sol, btc] = await Promise.all([
      fetch('http://127.0.0.1:29510', {
        method: 'POST',
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getHealth' }),
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(1200),
      }).then((r) => r.json()),
      fetch('http://127.0.0.1:29393/status', { signal: AbortSignal.timeout(1200) }),
    ]);
    return sol.result === 'ok' && btc.ok;
  } catch {
    return false;
  }
}
const server = http.createServer(async (req, res) => {
  try {
    const allowed = new Set(['localhost', '127.0.0.1', '[::1]']);
    const url = new URL(req.url, 'http://' + req.headers.host);
    if (!allowed.has(url.hostname) || (req.headers.origin && req.headers.origin !== url.origin))
      throw httpError(403, 'Use the loopback issuer address.');
    const path = decodeURIComponent(url.pathname);
    if (path === '/api/mainnet/bitcoin-orders') return await serveBitcoinOrders(req,res);
    if (path === '/api/mainnet/token-media') return await serveTokenMedia(req,res);
    if (path === '/api/mainnet/launches' || path === '/api/mainnet/launches/query') return await serveDirectory(req, res);
    if (req.method === 'GET' && path === '/api/status')
      return emit(res, 200, { canLaunch: await chainsReady(), canVerify: true, network: 'local' });
    if (req.method === 'POST' && path === '/api/launch') {
      if (!(await chainsReady()))
        throw httpError(503, 'Start the local chains with npm run chains -- start.');
      return await issue(await body(req), res);
    }
    if (req.method === 'GET' && path === '/api/issues') {
      const statuses = await Promise.all(
        (await readdir(jobs))
          .filter((s) => uuid.test(s))
          .map((id) => readJson(stateFile(id)).catch(() => null)),
      );
      return emit(res, 200, {
        issues: statuses
          .filter((s) => s?.status === 'complete')
          .map(({ id, summaryUrl }) => ({ id, summaryUrl })),
      });
    }
    if (req.method === 'GET' && path.startsWith('/api/launch/')) {
      const id = path.split('/')[3];
      if (!uuid.test(id)) throw httpError(404, 'Unknown issue.');
      return emit(res, 200, await readJson(stateFile(id)));
    }
    if (req.method === 'POST' && path === '/api/verify') {
      const { id } = await body(req);
      if (id !== 'reference' && !uuid.test(id)) throw httpError(400, 'Unknown issue.');
      const dir = evidenceDirectory(id),
        summary = await readJson(join(dir, 'summary.json'));
      const records = await Promise.all(summary.transactions.map((t) => readJson(join(dir, t.file))));
      const result = verifyRecords(summary, records);
      if (id === 'reference' && result.ok)
        result.checks.push(
          verifyCheckpoint(
            await readFile(join(dir, 'replay.json')),
            await readJson(join(dir, 'devnet-anchor.json')),
            records,
          ),
        );
      return emit(res, 200, result);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw httpError(405, 'Method unavailable.');
    if (path.startsWith('/api/')) throw httpError(404, 'Unknown endpoint.');
    if (path.startsWith('/evidence/local/')) {
      const [, , , id, file, ...rest] = path.split('/');
      if (!uuid.test(id) || !/^[\w-]+\.json$/.test(file) || rest.length)
        throw httpError(404, 'Unknown evidence.');
      return await serve(res, join(evidenceDirectory(id), file));
    }
    const dist = join(root, 'dist'),
      file = resolve(dist, '.' + (path === '/' ? '/index.html' : path));
    if (!file.startsWith(dist + sep) || !(await stat(file)).isFile()) throw httpError(404, 'File missing.');
    await serve(res, file);
  } catch (e) {
    emit(res, e.status || (e.code === 'ENOENT' ? 404 : 500), {
      error: e.status ? e.message : e.code === 'ENOENT' ? 'File missing.' : 'Request failed.',
    });
  }
});
const port = Number(process.env.PORT || 4173);
server.listen(port, '127.0.0.1', () => console.log('Satfold launchpad at http://127.0.0.1:' + port));
