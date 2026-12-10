import assert from 'node:assert/strict';
import { MAINNET } from './meteora.mjs';
import { MAINNET_SUPPLY, assertMainnetSupply } from './preset.mjs';
import { requireFeeBps } from './trading-fee.mjs';

export function checkReleasePin(pin, proof) {
  assertMainnetSupply(pin);
  assert.equal(proof.config, pin.config, 'Configuration address differs from the release pin.');
  assert.equal(proof.configHash, pin.configHash, 'Configuration bytes differ from the release hash.');
  assert(
    proof.quoteMint === MAINNET.wbtcMint &&
      proof.decimals === MAINNET_SUPPLY.decimals &&
      proof.tokenType === 0 &&
      proof.tokenUpdateAuthority === 1 &&
      proof.fixedTokenSupplyFlag === 1 &&
      proof.migrationOption === 1 &&
      proof.solanaAllocation === pin.solanaAllocation &&
      proof.postMigrationSupply === pin.solanaAllocation,
    'Finalized DBC account fails the launch policy.',
  );
  if (pin.feeBps == null) return 'historical';
  assert.equal(
    proof.feeBps,
    requireFeeBps(pin.feeBps),
    'The fixed DBC and DAMM fee must match the published tier.',
  );
  return 'launchable';
}
