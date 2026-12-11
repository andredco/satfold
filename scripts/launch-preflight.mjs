// Read-only checks against the same sources and policy used by the launchpad.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { payments } from 'bitcoinjs-lib';
import { MAINNET, getMainnetTemplates, readConfigProof, readNetworkProof } from '../mainnet/meteora.mjs';
import { BITCOIN_GENESIS, getBitcoinTip } from '../mainnet/bitcoin.mjs';
import {
  ATTESTED_PROFILE,
  INVENTORY_PROFILE,
  isAttestedProfile,
  MAINNET_SUPPLY,
  assertMainnetSupply,
} from '../mainnet/preset.mjs';
import { MIN_FEE_BPS, MAX_FEE_BPS } from '../mainnet/trading-fee.mjs';
import { verifyGenesisVector, VECTOR_SCOPE } from '../mainnet/launch-vector.mjs';
import { EXAMPLE_POOL, EXAMPLE_MINT } from '../mainnet/market-history.mjs';

import { checkReleasePin } from '../mainnet/release-pin.mjs';
import { publicOrigin } from '../server/shared-origin.mjs';
export { checkReleasePin };

const defaultOrigin = 'http://127.0.0.1:5174';
// The public payer used by the bundled unsigned mainnet simulation. No signer is accessed.
const sampleOwner = '6nYPPoSuVwKbVCZMQxhMAQRJAnCT4nivfX1qvDHYjuEM';
const record = async (file) =>
  JSON.parse(await readFile(new URL('../public/evidence/' + file, import.meta.url), 'utf8'));
const timeout = () => AbortSignal.timeout(20000);

export function checkSimulation(report, bps, profile = ATTESTED_PROFILE) {
  assertMainnetSupply(report.supply);
  assert(
    report.status === 'unsigned-simulation-only' &&
      report.signature === null &&
      report.broadcast === false &&
      report.network === 'solana-mainnet-beta' &&
      report.genesisHash === MAINNET.genesisHash &&
      report.profile === profile &&
      report.memo?.startsWith(profile + ' genesis ') &&
      Number.isSafeInteger(report.slot) &&
      report.slot > 0 &&
      report.supply.bitcoinAllocation === MAINNET_SUPPLY.bitcoinAllocation &&
      report.quoteMint === MAINNET.wbtcMint &&
      report.quoteMintDecimals === 8 &&
      report.baseVaultAmount === MAINNET_SUPPLY.solanaAllocation &&
      report.mintSupply === MAINNET_SUPPLY.solanaAllocation &&
      report.mintAuthority === null &&
      report.freezeAuthority === null &&
      report.fixedTradingFee === true &&
      report.dbcFeeBps === bps &&
      report.graduatedFeeBps === bps,
    'Bundled unsigned launch report differs from the expected network, allocation or trading fee.',
  );
  return report.slot;
}

async function inspectCatalog(pins) {
  assert(
    pins.length,
    'No release fee tier in mainnet/release-template.mjs. A finalized configuration and its reviewed hash are required.',
  );
  const activation = [];
  for (const pin of pins) {
    const entry = { config: pin.config, sha256: pin.configHash, feeBps: pin.feeBps ?? null };
    try {
      const proof = await readConfigProof(pin.config, { signal: timeout() });
      activation.push({ ...entry, slot: proof.slot, use: checkReleasePin(pin, proof) });
    } catch (error) {
      activation.push({ ...entry, use: 'blocked', reason: error.message });
    }
  }
  const count = activation.filter((row) => row.use === 'launchable').length;
  const blocked = activation.filter((row) => row.use === 'blocked').length;
  return {
    status: count > 0 && !blocked ? 'pass' : 'blocked',
    summary: count + ' live fee tier(s) verified. ' + blocked + ' invalid or unavailable pin(s).',
    pins: activation,
  };
}

async function simulations() {
  const [min, max, inventory, swap, vector] = await Promise.all(
    [
      'launch-mainnet-minimum-fee.json',
      'launch-mainnet-simulation.json',
      'launch-mainnet-v3-simulation.json',
      'market-swap-simulation.json',
      'satfold-genesis-vector.json',
    ].map(record),
  );
  const slots = [checkSimulation(min, MIN_FEE_BPS), checkSimulation(max, MAX_FEE_BPS)];
  assert(
    swap.kind === 'unsigned-external-pool-swap-simulation' &&
      swap.network === 'solana-mainnet' &&
      swap.broadcast === false &&
      swap.signature === null &&
      swap.quote?.pool === EXAMPLE_POOL &&
      swap.mint === EXAMPLE_MINT &&
      swap.quote.quoteMint === MAINNET.wbtcMint &&
      Number.isSafeInteger(swap.slot) &&
      BigInt(swap.received) >= BigInt(swap.minimum) &&
      BigInt(swap.minimum) > 0n,
    'The external WBTC pool report differs from the expected unsigned simulation.',
  );
  verifyGenesisVector(vector);
  return {
    summary:
      'Bundled reports cover unsigned Solana launch and external-pool swap simulations. The ML-DSA-44 vector verifies offline.',
    launchSlots: slots,
    inventoryProfileSimulationSlot: checkSimulation(inventory, MAX_FEE_BPS, INVENTORY_PROFILE),
    externalSwapSlot: swap.slot,
    feeBps: [MIN_FEE_BPS, MAX_FEE_BPS],
    vectorScope: VECTOR_SCOPE,
  };
}

async function inspectDirectory(origin, pin) {
  const url = new URL('/api/mainnet/launches', origin);
  if (pin) url.search = new URLSearchParams({ config: pin.config, hash: pin.configHash, limit: '1' });
  const response = await fetch(url, { signal: timeout(), redirect: 'error' });
  const value = await response.json();
  if (!pin) {
    if (response.status === 503) throw Error(value.error || 'The shared release has not activated.');
    assert(
      response.status === 400 && value.error === 'Provide the active Solana configuration and its SHA-256.',
      'The local directory did not return its missing-pin response.',
    );
    return {
      summary: 'Local directory handler reached. A published pin is needed to query actual releases.',
    };
  }
  assert(
    response.ok && Number.isSafeInteger(value.total) && value.total >= 0 && Array.isArray(value.ids),
    'Local directory failed its pinned query.',
  );
  return { summary: 'Local directory answered a pinned query.', candidateCount: value.total };
}

async function inspectArtwork(origin) {
  const response = await fetch(new URL('/api/mainnet/token-media', origin), {
    signal: timeout(),
    redirect: 'error',
  });
  const result = await response.json();
  assert(
    response.ok && result.enabled && ['Pinata', 'Kubo'].includes(result.service),
    'Local artwork publishing unavailable. Configure SATFOLD_PINATA_JWT, SATFOLD_KUBO_API, a managed Kubo node, or supply a public metadata URI.',
  );
  return {
    summary:
      result.service + ' artwork publisher configured on the local server. Credential and upload not tested.',
  };
}

async function solFunding() {
  const { buildSolConversion } = await import('../mainnet/sol-conversion.mjs');
  const q = await buildSolConversion({
    direction: 'buy',
    owner: sampleOwner,
    amountRaw: '11000000',
    signal: timeout(),
  });
  return {
    summary: 'Jupiter returned an unsigned SOL-to-WBTC route for 0.011 SOL.',
    minimumWbtcBaseUnits: q.minimumOutRaw,
    route: q.route,
  };
}

async function bitcoinFunding() {
  const { quoteBitcoinFunding } = await import('../mainnet/bitcoin-payment.mjs');
  const refundAddress = payments.p2wpkh({ hash: Buffer.alloc(20, 3) }).address;
  const q = await quoteBitcoinFunding({
    amountRaw: '100000',
    refundAddress,
    recipient: sampleOwner,
    dryRun: true,
    signal: timeout(),
  });
  return {
    summary: 'BTC funding provider returned a dry-run BTC-to-SOL quote for 100,000 sats.',
    provider: q.provider,
    minimumLamports: q.minimumRaw,
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      json: { type: 'boolean' },
      help: { type: 'boolean' },
      origin: { type: 'string', default: defaultOrigin },
      inscription: { type: 'string' },
      'require-public': { type: 'boolean' },
      'require-native-launch': { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(
      'npm run mainnet:preflight -- [--origin URL] [--inscription <txid>i0] [--require-native-launch] [--require-public] [--json]',
    );
    return;
  }
  const origin = new URL(values.origin);
  assert(
    ['http:', 'https:'].includes(origin.protocol) &&
      !origin.username &&
      !origin.password &&
      origin.pathname === '/' &&
      !origin.hash &&
      !origin.search,
    'Provide the launchpad origin without a path or credentials.',
  );
  assert(
    origin.protocol === 'https:' || ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname),
    'Use HTTPS when checking a public shared service.',
  );
  if (values.inscription)
    assert(
      /^[a-f0-9]{64}i0$/.test(values.inscription),
      'Expected a Bitcoin genesis inscription ID ending in i0.',
    );
  const checks = [];
  if (values['require-public']) {
    try {
      publicOrigin(origin.origin);
    } catch {
      checks.push({
        name: 'Public HTTPS origin', required: true, status: 'blocked',
        summary: 'Supply the live public HTTPS origin with --origin to check its hosted directory and Bitcoin order book.',
      });
    }
  }
  async function run(name, required, fn) {
    try {
      return { name, required, status: 'pass', ...(await fn()) };
    } catch (error) {
      return { name, required, status: required ? 'blocked' : 'unavailable', summary: error.message };
    }
  }
  let pins = [],
    pinError;
  try {
    pins = getMainnetTemplates();
  } catch (error) {
    pinError = error;
  }
  checks.push(
    ...(await Promise.all([
      run('Solana mainnet', true, async () => {
        const r = await readNetworkProof({ signal: timeout() });
        return {
          summary:
            'Pinned Solana mainnet genesis, executable DBC program and initialized WBTC mint verified at finalized commitment.',
          slot: r.slot,
          genesis: r.genesisHash,
          program: r.dbcProgram,
          wbtcMint: r.wbtcMint,
          rpc: MAINNET.rpc,
        };
      }),
      run('Bitcoin mainnet', true, async () => {
        const b = await getBitcoinTip({ signal: timeout() });
        return {
          summary: 'Bitcoin mainnet genesis matched. Tip header proof of work verified.',
          height: b.height,
          hash: b.blockHash,
          genesis: BITCOIN_GENESIS,
          sources: b.sources,
        };
      }),
      run('Public release activation', true, () => {
        if (pinError) throw pinError;
        return inspectCatalog(pins);
      }),
      run('Launch directory API', true, () => inspectDirectory(origin, pins[0])),
      ...(origin.protocol === 'https:'
        ? [
            run('Public shared service', true, async () => {
              const response = await fetch(new URL('/api/mainnet/shared-status', origin), {
                signal: timeout(),
                redirect: 'error',
              });
              const status = await response.json();
              assert(
                response.ok &&
                  status.origin === origin.origin &&
                  status.scope === 'release' &&
                  status.feeTiers > 0 &&
                  status.directory === true &&
                  status.bitcoinOrders === true,
                status.error || 'The shared service has not verified its release fee pins.',
              );
              return {
                summary: 'The requested HTTPS origin advertises the release-pinned directory and order book.',
                origin: origin.origin,
                feeTiers: status.feeTiers,
              };
            }),
          ]
        : [run('Local artwork upload', false, () => inspectArtwork(origin))]),
      run('SOL funding route', true, solFunding),
      run('BTC funding for Solana delivery', true, bitcoinFunding),
      run('Native Bitcoin settlement proof', true, async () => {
        const { verifyAllocationVector } = await import('../mainnet/bitcoin-allocation.mjs');
        const result = await verifyAllocationVector(await record('bitcoin-allocation-settlement.json'));
        return {
          summary:
            'Bitcoin Core regtest includes a BTC purchase and holder resale. The Solana issuance and price reference are offline fixtures.',
          scope: result.scope,
          settlementTxids: result.receipts.map((row) => row.txid),
          conservedUnits: result.totalUnits,
        };
      }),
      run('Published simulation artifacts', true, simulations),
    ])),
  );
  const hints = JSON.parse(
    await readFile(new URL('../mainnet/release-directory.json', import.meta.url), 'utf8'),
  );
  const id = values.inscription || hints[0];
  if (id) {
    checks.push(
      await run('Confirmed launch receipt', true, async () => {
        const { inspectMainnetLaunch } = await import('../mainnet/profile.mjs');
        const r = await inspectMainnetLaunch({ inscriptionId: id, signal: AbortSignal.timeout(75000) });
        assert(
          r.status === 'verified-genesis' &&
            r.directoryEligible &&
            isAttestedProfile(r.manifest?.protocol) &&
            (r.manifest.protocol !== INVENTORY_PROFILE || r.inventory) &&
            r.attestation,
          r.checks?.find((check) => check.status !== 'passed')?.detail ||
            'The supplied receipt did not verify an owner-attested Satfold launch.',
        );
        if (values['require-native-launch']) {
          assert(r.manifest.protocol === INVENTORY_PROFILE && r.inventory,
            'A confirmed v3 launch with a verified Bitcoin inventory is required.');
          if (origin.protocol === 'https:') {
            const orders = new URL('/api/mainnet/bitcoin-orders', origin);
            orders.searchParams.set('mint', r.manifest.mint);
            const response = await fetch(orders, { signal: timeout(), redirect: 'error' });
            assert(response.ok && Array.isArray(await response.json()),
              'The public order book has not admitted the verified mint.');
          }
        }
        return {
          summary: 'Confirmed Bitcoin inscription and finalized Solana issuance verified.',
          inscriptionId: id,
          signature: r.signature,
          slot: r.solanaSlot,
          profile: r.manifest.protocol,
        };
      }),
    );
  } else
    checks.push({
      name: 'Confirmed launch receipt',
      required: !!values['require-native-launch'],
      status: values['require-native-launch'] ? 'blocked' : 'unavailable',
      summary:
        'No Bitcoin inscription ID is bundled in the release directory. Supply --inscription to verify a funded mainnet launch.',
    });
  const ready = checks.every((c) => !c.required || c.status === 'pass');
  const report = {
    checkedAt: new Date().toISOString(), ready, origin: origin.origin,
    publicServiceVerified: checks.some(c => c.name === 'Public shared service' && c.status === 'pass'),
    nativeLaunchVerified: checks.some(c =>
      c.name === 'Confirmed launch receipt' && c.status === 'pass' && c.profile === INVENTORY_PROFILE),
    checks,
  };
  if (values.json) console.log(JSON.stringify(report, null, 2));
  else {
    console.log('Satfold mainnet preflight\n' + report.checkedAt + ' · ' + report.origin + '\n');
    for (const c of checks) {
      console.log('[' + c.status.toUpperCase() + '] ' + c.name + '  ' + c.summary);
      const details = Object.fromEntries(
        Object.entries(c).filter(([key]) => !['name', 'required', 'status', 'summary'].includes(key)),
      );
      if (Object.keys(details).length) console.log('  ' + JSON.stringify(details));
    }
    console.log(
      '\n' + (ready ? 'Required release checks passed.' : 'Mainnet release checks are incomplete.'),
    );
  }
  if (!ready) process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
