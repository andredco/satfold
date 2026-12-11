import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { publicOrigin } from './server/shared-origin.mjs';
import { createTokenMedia } from './server/token-media.mjs';
import { createBitcoinOrders } from './server/bitcoin-orders.mjs';
import { createLaunchDirectory } from './server/launch-directory.mjs';

const here = path => fileURLToPath(new URL(path, import.meta.url));
const require = createRequire(import.meta.url);
const browserEntries = {
  './mainnet-bitcoin.mjs': 'mainnet/bitcoin.mjs',
  './meteora-mainnet.mjs': 'mainnet/meteora.mjs',
  './issuer-mainnet.mjs': 'mainnet/issuer.mjs',
  './profile-mainnet.mjs': 'mainnet/profile.mjs',
  './timestamp-mainnet.mjs': 'mainnet/timestamp.mjs',
  './verify-browser.mjs': 'client/verify.mjs',
  './publish-browser.mjs': 'client/publish.mjs',
  './signet-browser.mjs': 'client/signet.mjs',
  './settle-browser.mjs': 'client/settle.mjs',
};

// The CLI verifies signatures with Node crypto. The browser uses the same
// protocol rules with its existing browser-compatible signature implementation.
const resolveBrowserEntries = {
  name: 'kilnmark-browser-entries',
  enforce: 'pre',
  resolveId(id, importer) {
    if (id === './crypto.mjs' && importer === here('protocol/index.mjs')) {
      return here('client/crypto-browser.mjs');
    }
    if (importer?.startsWith(here('web/')) && Object.hasOwn(browserEntries, id)) {
      return here(browserEntries[id]);
    }
  },
};

// An explicitly enabled local issuer runs separately with npm start. Preserving
// Host and Origin lets the issuer enforce its normal same-origin checks.
const issuerTarget = { target: 'http://127.0.0.1:4173', changeOrigin: false };
const issuer = process.env.KILNMARK_LOCAL_API === '1'
  ? { '/api/': issuerTarget, '/evidence/local/': issuerTarget }
  : undefined;

function privateOperator(server, enabled) {
  server.middlewares.use('/satfold-operator', async (req, res, next) => {
    const localPeer = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
    const localHost = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]+)?$/.test(req.headers.host || '');
    if (!enabled || !localPeer || !localHost || req.method !== 'GET' || req.url.split('?')[0] !== '/') {
      res.writeHead(404).end();
      return;
    }
    try {
      const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Satfold · local operator</title></head><body><div id="operator"></div><script type="module" src="/@fs' + here('mainnet/operator-entry.jsx') + '"></script></body></html>';
      const page = await server.transformIndexHtml('/satfold-operator', html);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "frame-ancestors 'none'" }).end(page);
    } catch (error) {
      next(error);
    }
  });
}
function registerLaunchDirectory(server) {
  const directory = createLaunchDirectory(here('.kilnmark/mainnet-launches'));
  const orders = createBitcoinOrders(here('.kilnmark/mainnet-launches'));
  server.middlewares.use(orders);
  server.httpServer?.once('close', orders.close);
  server.middlewares.use(directory);
  server.middlewares.use(createTokenMedia());
  server.httpServer?.once('close', directory.close);
}

export default defineConfig({
  root: here('web'),
  base: './',
  cacheDir: here(process.env.SATFOLD_OPERATOR === '1' ? 'node_modules/.vite-operator' : 'node_modules/.vite'),
  publicDir: here('public'),
  plugins: [resolveBrowserEntries, react(), {
    name: 'kilnmark-launch-directory',
    configureServer(server) {
      privateOperator(server, process.env.SATFOLD_OPERATOR === '1');
      registerLaunchDirectory(server);
    },
    configurePreviewServer(server) {
      privateOperator(server, false);
      registerLaunchDirectory(server);
    },
  }],
  resolve: {
    alias: [{ find: /^buffer$/, replacement: require.resolve('buffer/') }],
  },
  define: {
    'import.meta.env.SATFOLD_PUBLIC_ORIGIN': JSON.stringify(publicOrigin(process.env.SATFOLD_PUBLIC_ORIGIN) || ''),
    'process.env.DEBUG': 'undefined',
    'process.browser': 'true',
    'import.meta.env.VITE_LOCAL_ISSUER': JSON.stringify(issuer ? '1' : '0'),
  },
  server: {
    host: '127.0.0.1',
    port: 5174,
    strictPort: true,
    proxy: issuer,
    fs: { allow: ['web', 'client', 'protocol', 'mainnet', 'public', 'node_modules'].map(here) },
  },
  preview: { host: '127.0.0.1', port: 4174, strictPort: true },
  build: { outDir: here('dist'), emptyOutDir: true, target: 'es2022' },
});
