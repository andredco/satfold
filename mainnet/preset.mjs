// Amounts use six decimal places on both ledgers. WBTC quotes use eight.
export const MAINNET_SUPPLY = Object.freeze({
  decimals: 6,
  cap: '1000000000000000',
  solanaAllocation: '500000000000000',
  bitcoinAllocation: '500000000000000',
});

export function assertMainnetSupply(input) {
  if (!input || ['decimals', 'cap', 'solanaAllocation'].some((key) => input[key] !== MAINNET_SUPPLY[key])) {
    throw new Error('The fixed allocation requires six decimals and 500 million tokens per chain.');
  }
}

export const ATTESTED_PROFILE = 'satfold/dbc-2';
export const INVENTORY_PROFILE = 'satfold/dbc-3';
export const isAttestedProfile = protocol => protocol === ATTESTED_PROFILE || protocol === INVENTORY_PROFILE;
export const LEGACY_PROFILE = 'kilnmark/dbc-1';
// The first v2 release acceptance simulation is a reproducible network boundary for admission.
export const FIRST_ATTESTED_SLOT = 479850388;
export const LEGACY_ADMISSION_REASON =
  'This historical-format receipt can be inspected. Directory admission from Solana slot 479850388 requires an owner-signed Satfold v2 or v3 genesis.';
export function eligibleGenesisProfile(protocol, finalizedSlot) {
  return (
    Number.isSafeInteger(finalizedSlot) &&
    finalizedSlot >= 0 &&
    (isAttestedProfile(protocol) || (protocol === LEGACY_PROFILE && finalizedSlot < FIRST_ATTESTED_SLOT))
  );
}
