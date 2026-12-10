import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { checkReleasePin, checkSimulation } from '../scripts/launch-preflight.mjs';
import { MAINNET } from './meteora.mjs';
import { MAINNET_SUPPLY } from './preset.mjs';

const simulation = JSON.parse(
  await readFile(new URL('../public/evidence/launch-mainnet-simulation.json', import.meta.url), 'utf8'),
);

test('release readiness requires the exact finalized account, allocations and an activated fee tier', () => {
  const pin = { ...MAINNET_SUPPLY, config: simulation.config, configHash: simulation.configHash, feeBps: 300 };
  const decoded = {
    ...pin,
    quoteMint: MAINNET.wbtcMint,
    tokenType: 0,
    tokenUpdateAuthority: 1,
    fixedTokenSupplyFlag: 1,
    migrationOption: 1,
    postMigrationSupply: pin.solanaAllocation,
  };
  assert.equal(checkReleasePin(pin, decoded), 'launchable');
  assert.equal(checkReleasePin({ ...pin, feeBps: undefined }, decoded), 'historical');
  for (const difference of [
    { config: MAINNET.wbtcMint },
    { configHash: '0'.repeat(64) },
    { feeBps: null },
    { feeBps: 25 },
    { quoteMint: pin.config },
    { tokenUpdateAuthority: 0 },
    { postMigrationSupply: '1' },
  ]) {
    assert.throws(() => checkReleasePin(pin, { ...decoded, ...difference }));
  }
});

test('archived launch reports must retain their unsigned simulation scope and launch terms', () => {
  assert.equal(checkSimulation(simulation, 300), simulation.slot);
  for (const difference of [
    { status: 'confirmed' },
    { signature: 'unverified' },
    { broadcast: true },
    { quoteMint: simulation.mint },
    { mintSupply: '0' },
    { mintAuthority: simulation.payer },
    { graduatedFeeBps: 25 },
  ]) {
    assert.throws(() => checkSimulation({ ...simulation, ...difference }, 300));
  }
});
