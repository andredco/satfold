// Read-only acceptance of the same WBTC swap message and balance checks used by
// the wallet review. Only public addresses are needed. No signing or submission.
import { readPoolProof } from './meteora.mjs';
import { simulatePoolBuy } from './pool-trade.mjs';
import { EXAMPLE_MINT, EXAMPLE_POOL } from './market-history.mjs';

const owner = process.argv[2] || 'C6SFzGW5qWHdZXf6YQ7YuaBqnKo3pLEFKWm2D6vHTwGA';
const input = process.argv[3] || '0.000001';
const market = await readPoolProof(EXAMPLE_POOL);
const entry = {
  mint: EXAMPLE_MINT,
  pool: EXAMPLE_POOL,
  decimals: market.baseDecimals,
  config: market.config,
  configHash: market.configHash,
};
const result = await simulatePoolBuy(entry, input, owner);
console.log(
  JSON.stringify(
    {
      network: 'solana-mainnet',
      kind: 'unsigned-external-pool-swap-simulation',
      signature: null,
      broadcast: false,
      ...result,
    },
    null,
    2,
  ),
);
