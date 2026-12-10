import { getMainnetTemplates, getMainnetTemplateByConfig, isLoopback } from './template.mjs';
import releasedIds from './release-directory.json' with { type: 'json' };

const receiptId = /^[0-9a-f]{64}i0$/;
const directoryEvent = 'kilnmark:registry';
const prefix = 'kilnmark:registry:v1:';
const PAGE_SIZE = 12;
const endpoint = () => new URL('api/mainnet/launches', new URL('./', document.baseURI));
const keyFor = (pin) => prefix + pin.config + ':' + pin.configHash + ':';
const messageOf = (result) =>
  result.checks?.find((c) => c.status === 'failed' || (c.status === 'pending' && c.detail))?.detail;

function localIds(pin) {
  const keys = [];
  try {
    const keyPrefix = keyFor(pin);
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(keyPrefix) && receiptId.test(k.slice(keyPrefix.length)))
        keys.push({ id: k.slice(keyPrefix.length), time: Number(localStorage.getItem(k)) || 0 });
    }
  } catch {
    /* The host and direct receipt links work without browser storage. */
  }
  return keys.sort((a, b) => b.time - a.time || a.id.localeCompare(b.id)).map((k) => k.id);
}

function stash(id, pin) {
  try {
    const key = keyFor(pin) + id;
    if (localStorage.getItem(key) !== null) return;
    const previous = localIds(pin);
    localStorage.setItem(key, String(Date.now()));
    for (const old of previous.slice(127)) localStorage.removeItem(keyFor(pin) + old);
    globalThis.dispatchEvent(new Event(directoryEvent));
  } catch {
    /* Shared directory admission still runs when storage is unavailable. */
  }
}

export function subscribeRegistry(listener) {
  const onStorage = (event) => {
    if (
      event.key == null ||
      event.key.startsWith(prefix) ||
      event.key.startsWith('kilnmark:mainnet:operator:active:')
    )
      listener();
  };
  window.addEventListener(directoryEvent, listener);
  window.addEventListener('kilnmark:template', listener);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(directoryEvent, listener);
    window.removeEventListener('kilnmark:template', listener);
    window.removeEventListener('storage', onStorage);
  };
}

const canShare = () => isLoopback() || (globalThis.location?.protocol === 'https:' && globalThis.location.origin === import.meta.env?.SATFOLD_PUBLIC_ORIGIN);

const sharing = new Map();
async function share(id, pin) {
  if (!canShare()) return { shared: false, scope: 'browser' };
  const key = keyFor(pin) + id;
  if (sharing.has(key)) return sharing.get(key);
  const request = (async () => {
    try {
      const response = await fetch(endpoint(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inscriptionId: id, config: pin.config, configHash: pin.configHash }),
        signal: AbortSignal.timeout(90000),
      });
      const record = await response.json();
      const shared = response.ok && record.inscriptionId === id && receiptId.test(record.canonicalId);
      if (shared && record.canonicalId !== id) {
        stash(record.canonicalId, pin);
        try {
          localStorage.removeItem(keyFor(pin) + id);
        } catch {
          /* Optional browser cache. */
        }
      }
      return { shared, error: record.error };
    } catch {
      return { shared: false, error: 'Shared launch directory unavailable.' };
    }
  })();
  sharing.set(key, request);
  try {
    return await request;
  } finally {
    sharing.delete(key);
  }
}

// A matched reveal can be saved immediately. Shared admission independently
// verifies both chains and only accepts confirmed registrations.
export async function rememberLaunch(inscriptionId, { publish = true, config, configHash } = {}) {
  if (!receiptId.test(inscriptionId)) throw Error('Enter a Satfold genesis inscription ID ending in i0.');
  const pins = getMainnetTemplates();
  if (!pins.length) return { shared: false, error: 'An active mainnet configuration is required.' };
  let pin = config ? getMainnetTemplateByConfig(config, configHash) : pins.length === 1 ? pins[0] : null;
  if (!pin && !config) {
    const launch = await getVerifiedLaunch(inscriptionId);
    pin = getMainnetTemplateByConfig(launch.config, launch.configHash);
  }
  if (!pin) return { shared: false, error: 'This configuration is not active.' };
  stash(inscriptionId, pin);
  return publish ? share(inscriptionId, pin) : { shared: false, scope: 'browser' };
}

export async function getVerifiedLaunch(inscriptionId, { signal } = {}) {
  if (!receiptId.test(inscriptionId)) throw Error('Enter a Satfold genesis inscription ID ending in i0.');
  if (!getMainnetTemplates().length)
    throw Object.assign(Error('Activate the mainnet configuration to verify this token.'), {
      status: 'incomplete',
    });
  const { inspectMainnetLaunch } = await import('./profile.mjs');
  const timeout = AbortSignal.timeout(75000);
  const result = await inspectMainnetLaunch({
    inscriptionId,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  signal?.throwIfAborted();
  if (
    !result.ok ||
    result.status !== 'verified-genesis' ||
    result.directoryEligible === false ||
    !getMainnetTemplateByConfig(result.manifest?.config, result.manifest?.configHash)
  )
    throw Object.assign(
      Error(
        result.eligibilityReason ||
          messageOf(result) ||
          'This launch has not passed the active mainnet configuration checks.',
      ),
      {
        status: result.directoryEligible === false ? 'ineligible' : result.ok ? 'incomplete' : result.status,
      },
    );
  const m = result.manifest;
  return {
    id: inscriptionId,
    inscriptionId,
    protocol:m.protocol, bitcoinInventory:m.bitcoinInventory ?? null, bitcoinInventoryCheckpoint:m.bitcoinInventoryCheckpoint ?? null, inventory:result.inventory ?? null,
    name: m.name,
    symbol: m.symbol,
    mint: m.mint,
    pool: m.pool,
    config: m.config,
    configHash: m.configHash,
    quoteMint: m.quoteMint,
    signature: result.signature,
    cap: m.cap,
    solanaAllocation: m.solanaAllocation,
    bitcoinAllocation: result.allocation.bitcoinAtGenesis,
    decimals: m.decimals,
    owner: m.owner,
    creator: m.creator,
    feeBps: result.feeBps,
    templateScope: result.templateScope,
    bitcoinHeight: result.bitcoinHeight,
    bitcoinBlockHash: result.bitcoinBlockHash,
    accounting: result.accounting,
    bondingPrice: result.bondingPrice,
    attestation: result.attestation ?? null,
    solanaSlot: result.solanaSlot,
    launchTime: result.launchTime,
  };
}

// The browse table can reuse a recent proof while moving between Home and Markets.
// Active configurations are checked on every hit. Trading, accounting and explicit verification
// continue to request fresh evidence through their existing entry points.
const browseProofs = new Map();
async function readListing(id, signal, directoryCache) {
  const lookup = browseProofs.get(id);
  if (
    directoryCache === true &&
    lookup &&
    lookup.until > Date.now() &&
    getMainnetTemplateByConfig(lookup.launch.config, lookup.launch.configHash)
  )
    return lookup.launch;
  const launch = await getVerifiedLaunch(id, { signal });
  if (typeof directoryCache === 'boolean') {
    browseProofs.delete(id);
    browseProofs.set(id, { launch, until: Date.now() + 30000 });
    if (browseProofs.size > 400) browseProofs.delete(browseProofs.keys().next().value);
  }
  return launch;
}

export async function listVerifiedLaunches({ signal, page = 0, pageSize = PAGE_SIZE, directoryCache } = {}) {
  if (!Number.isSafeInteger(page) || page < 0 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 40)
    throw Error('Invalid launch directory page.');
  const pins = getMainnetTemplates();
  const result = {
    launches: [],
    pending: 0,
    invalid: 0,
    ineligible: 0,
    totalCandidates: 0,
    partial: false,
    sourceUnavailable: false,
    templateMissing: !pins.length,
    nextPage: null,
  };
  if (!pins.length) return result;
  const known = [...new Set(pins.flatMap(localIds))];
  const hints = [...new Set([...known, ...releasedIds.filter((id) => receiptId.test(id))])];
  const start = page * pageSize;
  let ids = hints.slice(start, start + pageSize);
  let shared = [];
  result.totalCandidates = hints.length;
  if (canShare()) {
    try {
      const url = endpoint();
      // The server already has the release catalog. Send all browser hints across
      // the selected fee tiers so a large directory never loses its later pages.
      let request;
      if (pins.length === 1 && known.length <= 80) {
        url.search = new URLSearchParams({
          config: pins[0].config,
          hash: pins[0].configHash,
          offset: String(start),
          limit: String(pageSize),
          known: known.join(','),
        });
      } else {
        url.pathname += '/query';
        request = {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pins: pins.map((pin) => [pin.config, pin.configHash]),
            offset: start,
            limit: pageSize,
            known,
          }),
        };
      }
      const timeout = AbortSignal.timeout(8000);
      const response = await fetch(url, {
        ...request,
        cache: 'no-store',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!response.ok) throw Error();
      const data = await response.json();
      if (
        !Array.isArray(data.ids) ||
        data.ids.length > pageSize ||
        data.ids.some((id) => !receiptId.test(id)) ||
        !Array.isArray(data.shared) ||
        data.shared.some((id) => !data.ids.includes(id)) ||
        !Number.isSafeInteger(data.total) ||
        data.total < 0
      )
        throw Error();
      ids = data.ids;
      shared = data.shared;
      result.totalCandidates = data.total;
    } catch {
      signal?.throwIfAborted();
      result.partial = result.sourceUnavailable = true;
    }
  }
  const sharedSet = new Set(shared);
  if (start + pageSize < result.totalCandidates) result.nextPage = page + 1;
  const verified = new Map();
  for (let i = 0; i < ids.length; i += 2) {
    const pair = ids.slice(i, i + 2);
    const batch = await Promise.allSettled(pair.map((id) => readListing(id, signal, directoryCache)));
    signal?.throwIfAborted();
    for (const it of batch) {
      if (it.status === 'rejected') {
        if (it.reason.status === 'invalid') result.invalid++;
        else if (it.reason.status === 'ineligible') result.ineligible++;
        else result.pending++;
        continue;
      }
      const launch = it.value;
      // Anyone can reinscribe identical genesis bytes. One mint represents one launch.
      if (!verified.has(launch.mint)) verified.set(launch.mint, launch);
      const pin = getMainnetTemplateByConfig(launch.config, launch.configHash);
      if (pin && !sharedSet.has(launch.id) && !result.sourceUnavailable) void share(launch.id, pin);
    }
  }
  result.launches = [...verified.values()].sort(
    (a, b) => b.solanaSlot - a.solanaSlot || a.mint.localeCompare(b.mint),
  );
  result.partial ||= result.pending > 0 || result.nextPage !== null;
  return result;
}
