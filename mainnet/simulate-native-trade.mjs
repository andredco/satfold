// Reproduce a wallet-scoped atomic trade using finalized public pool state and an unsigned simulation.
import { parseArgs } from 'node:util';
import { readPoolProof } from './meteora.mjs';
import { simulateCompactTrade } from './native-trade.mjs';

const { values } = parseArgs({
  options: {
    pool: { type: 'string' },
    owner: { type: 'string' },
    amount: { type: 'string' },
    direction: { type: 'string' },
  },
});
if (!values.pool || !values.owner || !values.amount || !['buy', 'sell'].includes(values.direction))
  throw Error('Supply --direction buy|sell --pool ADDRESS --owner FUNDED_PUBLIC_ADDRESS --amount DECIMAL.');
const market = await readPoolProof(values.pool);
const entry = {
  pool: market.pool,
  config: market.config,
  configHash: market.configHash,
  mint: market.baseMint,
  decimals: market.baseDecimals,
};
const review = await simulateCompactTrade({
  entry,
  owner: values.owner,
  direction: values.direction,
  amount: values.amount,
});
console.log(
  JSON.stringify(
    {
      kind: 'unsigned-external-market-test',
      network: 'solana-mainnet',
      signature: null,
      broadcast: false,
      review,
    },
    null,
    2,
  ),
);
