import {
  INVENTORY_PROFILE,
  isAttestedProfile,
  eligibleGenesisProfile,
  LEGACY_ADMISSION_REASON,
} from '../mainnet/preset.mjs';
import { DatabaseSync } from 'node:sqlite';
import { sharedRequest, requireSharedPin } from './shared-origin.mjs';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import releaseDirectory from '../mainnet/release-directory.json' with { type: 'json' };

const route = '/api/mainnet/launches';
const idPattern = /^[0-9a-f]{64}i0$/;
const address = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const hash = /^[a-f0-9]{64}$/;
const releaseHints = releaseDirectory.filter((id) => idPattern.test(id));
const maxPins = 512;
const hintsPerPin = 128;
// Each stored browser hint is a 64-character transaction ID followed by i0.
const maxQueryBytes = maxPins * (hintsPerPin * 70 + 128) + 1024;
const failure = (status, message) => Object.assign(Error(message), { status });
const reply = (res, status, data) => {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(data));
};
function checkPin(config, configHash) {
  if (
    typeof config !== 'string' ||
    !address.test(config) ||
    typeof configHash !== 'string' ||
    !hash.test(configHash)
  )
    throw failure(400, 'Provide the active Solana configuration and its SHA-256.');
}
async function body(req, maxBytes = 1024) {
  if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
    throw failure(415, 'Use a JSON launch registration.');
  const chunks = [];
  let count = 0;
  for await (const chunk of req) {
    count += chunk.length;
    if (count > maxBytes) throw failure(413, 'Registration exceeds the size limit.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw failure(400, 'Invalid JSON launch registration.');
  }
}

// The directory is a source of discovery hints. On a private local activation
// the server has no browser pin; require the full genesis proof and group only
// under its actual on-chain config and digest. Every reader applies its own pin.
function admission(r, id, config, configHash) {
  const required = ['bitcoin', 'record', 'solana', 'issue', 'supply'];
  if (isAttestedProfile(r.manifest?.protocol)) required.push('attestation');
  if (r.manifest?.protocol === INVENTORY_PROFILE) {
    required.push('inventory');
    if (
      !r.inventory ||
      r.inventory.outpoint !== r.manifest.bitcoinInventory ||
      r.inventory.checkpointHash !== r.manifest.bitcoinInventoryCheckpoint
    )
      throw failure(
        r.status === 'invalid' ? 422 : 409,
        'Waiting for a verified Bitcoin inventory outpoint and confirmation checkpoint.',
      );
  }
  const proven = required.every((key) => r.checks?.some((c) => c.id === key && c.status === 'passed'));
  if (r.status === 'invalid') throw failure(422, 'This issuance failed genesis verification.');
  if (
    !proven ||
    !r.allocation ||
    r.inscriptionId !== id ||
    !Number.isSafeInteger(r.solanaSlot) ||
    !address.test(r.manifest?.mint || '')
  )
    throw failure(409, 'Waiting for confirmed Bitcoin and finalized Solana launch evidence.');
  if (!eligibleGenesisProfile(r.manifest.protocol, r.solanaSlot)) throw failure(422, LEGACY_ADMISSION_REASON);
  if (r.manifest.config !== config || r.manifest.configHash !== configHash)
    throw failure(422, 'The launch belongs to a different mainnet configuration.');
  return { id, mint: r.manifest.mint, slot: r.solanaSlot, protocol: r.manifest.protocol };
}

function openDirectory(root) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(root, 'directory.sqlite3'));
  db.exec(`
    PRAGMA busy_timeout = 2000;
    CREATE TABLE IF NOT EXISTS launches (
      config TEXT NOT NULL, hash TEXT NOT NULL, mint TEXT NOT NULL, id TEXT NOT NULL, slot INTEGER NOT NULL, profile TEXT, public_verified INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(config, hash, mint), UNIQUE(config, hash, id)
    );
    CREATE INDEX IF NOT EXISTS recent_launches ON launches(config, hash, slot DESC, id);
  `);
  if (
    !db
      .prepare('PRAGMA table_info(launches)')
      .all()
      .some((row) => row.name === 'profile')
  )
    db.exec('ALTER TABLE launches ADD COLUMN profile TEXT');
  if (
    !db
      .prepare('PRAGMA table_info(launches)')
      .all()
      .some((row) => row.name === 'public_verified')
  )
    db.exec('ALTER TABLE launches ADD COLUMN public_verified INTEGER NOT NULL DEFAULT 0');
  return db;
}

function pageFrom(db, pins, offset, limit, known, onlyPublic = false) {
  if (
    !Array.isArray(pins) ||
    pins.length < 1 ||
    pins.length > maxPins ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 40 ||
    !Array.isArray(known) ||
    known.length > pins.length * hintsPerPin ||
    known.some((id) => typeof id !== 'string' || !idPattern.test(id))
  )
    throw failure(400, 'Invalid launch directory page.');
  for (const pin of pins) {
    if (!Array.isArray(pin) || pin.length !== 2) throw failure(400, 'Invalid configuration reference.');
    checkPin(...pin);
  }
  const args = [JSON.stringify(pins), JSON.stringify([...new Set([...known, ...releaseHints])])];
  const catalog = `WITH candidates AS (
    SELECT id,slot FROM launches WHERE (config,hash) IN
    (SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?)) ${onlyPublic ? 'AND public_verified=1' : ''}
    UNION ALL SELECT value AS id,-1-CAST(key AS INTEGER) AS slot FROM json_each(?)
  ), ranked AS (SELECT id,MAX(slot) AS slot FROM candidates GROUP BY id)`;
  const total = db.prepare(catalog + ' SELECT COUNT(*) AS n FROM ranked').get(...args).n;
  const rows = db
    .prepare(catalog + ' SELECT id,slot FROM ranked ORDER BY slot DESC,id LIMIT ? OFFSET ?')
    .all(...args, limit, offset);
  return { total, ids: rows.map((r) => r.id), shared: rows.filter((r) => r.slot >= 0).map((r) => r.id) };
}
function store(db, config, digest, row, publicVerified) {
  db.prepare(
    'INSERT INTO launches(config, hash, mint, id, slot, profile, public_verified) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(config, hash, mint) DO UPDATE SET profile=excluded.profile,public_verified=MAX(launches.public_verified,excluded.public_verified) WHERE launches.id=excluded.id',
  ).run(config, digest, row.mint, row.id, row.slot, row.protocol, publicVerified ? 1 : 0);
  return db
    .prepare('SELECT id FROM launches WHERE config = ? AND hash = ? AND mint = ?')
    .get(config, digest, row.mint).id;
}
const inspectGenesis = async (inscriptionId, signal) =>
  (await import('../mainnet/profile.mjs')).inspectMainnetLaunch({ inscriptionId, signal });

export function createLaunchDirectory(root, inspect = inspectGenesis, service = null) {
  const inProgress = new Map();
  let directory;
  const database = () => (directory ??= openDirectory(root));
  async function serve(req, res, next) {
    const path = req.url?.split('?')[0];
    if (path !== route && path !== route + '/query') return next?.();
    try {
      const { url, pins } = sharedRequest(req, service);
      if (path === route + '/query') {
        if (req.method !== 'POST' || req.headers.origin !== url.origin)
          throw failure(403, 'Use the same-origin directory query.');
        const q = await body(
          req,
          pins ? Math.min(maxQueryBytes, pins.length * (hintsPerPin * 70 + 128) + 1024) : maxQueryBytes,
        );
        if (!q || !Array.isArray(q.pins) || q.pins.length > maxPins)
          throw failure(400, 'Invalid directory query.');
        if (pins)
          for (const pair of q.pins) {
            if (!Array.isArray(pair) || pair.length !== 2)
              throw failure(400, 'Invalid configuration reference.');
            requireSharedPin(pins, pair[0], pair[1]);
          }
        return reply(res, 200, pageFrom(database(), q.pins, q.offset, q.limit, q.known, !!pins));
      }
      if (req.method === 'GET') {
        const config = url.searchParams.get('config'),
          digest = url.searchParams.get('hash');
        checkPin(config, digest);
        requireSharedPin(pins, config, digest);
        const q = url.searchParams;
        return reply(
          res,
          200,
          pageFrom(
            database(),
            [[config, digest]],
            Number(q.get('offset') || 0),
            Number(q.get('limit') || 12),
            q.get('known') ? q.get('known').split(',') : [],
            !!pins,
          ),
        );
      }
      if (req.method !== 'POST') throw failure(405, 'Use GET or POST.');
      if (req.headers.origin !== url.origin)
        throw failure(403, 'A same-origin launchpad request is required.');
      const input = await body(req);
      if (!input || typeof input.inscriptionId !== 'string' || !idPattern.test(input.inscriptionId))
        throw failure(400, 'Enter a mainnet genesis inscription ID ending in i0.');
      const { inscriptionId, config, configHash } = input;
      checkPin(config, configHash);
      requireSharedPin(pins, config, configHash);
      if (
        pins &&
        database()
          .prepare('SELECT 1 FROM launches WHERE config=? AND hash=? AND id=? AND public_verified=1')
          .get(config, configHash, inscriptionId)
      )
        return reply(res, 200, { inscriptionId, canonicalId: inscriptionId });
      const key = [inscriptionId, config, configHash].join(':');
      let pending = inProgress.get(key);
      if (!pending) {
        if (inProgress.size >= 3)
          throw failure(429, 'Other launch proofs are being checked. Try again shortly.');
        pending = (async () => {
          const result = await inspect(inscriptionId, AbortSignal.timeout(75000));
          if (
            pins &&
            !(result.ok && result.status === 'verified-genesis' && result.templateScope === 'release')
          )
            throw failure(
              result.status === 'invalid' ? 422 : 409,
              'A confirmed release-pinned launch is required.',
            );
          const row = admission(result, inscriptionId, config, configHash);
          return store(database(), config, configHash, row, !!pins);
        })().finally(() => inProgress.delete(key));
        inProgress.set(key, pending);
      }
      return reply(res, 200, { inscriptionId, canonicalId: await pending });
    } catch (error) {
      const status = error.status || (error.name === 'TimeoutError' ? 503 : 500);
      return reply(res, status, {
        error: error.status ? error.message : 'The shared launch directory is unavailable.',
      });
    }
  }
  serve.requireNative = (mint, id, pins) => {
    if (!pins) return;
    if (!address.test(mint || '') || (id != null && !idPattern.test(id)))
      throw failure(400, 'Invalid native launch reference.');
    const rows = database()
      .prepare('SELECT id,config,hash FROM launches WHERE mint=? AND profile=? AND public_verified=1')
      .all(mint, INVENTORY_PROFILE);
    if (
      !rows.some(
        (row) =>
          (id == null || row.id === id) &&
          pins.some((pin) => pin.config === row.config && pin.configHash === row.hash),
      )
    )
      throw failure(
        404,
        'Register a confirmed native Bitcoin launch under a published fee tier before opening its order book.',
      );
  };
  serve.close = () => {
    directory?.close();
    directory = undefined;
  };
  return serve;
}
