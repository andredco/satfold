import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { VersionedTransaction } from '@solana/web3.js';
import { DynamicBondingCurveClient } from '@meteora-ag/dynamic-bonding-curve-sdk';
import { MAINNET, mainnetConnection, buildLaunchTransaction, readConfigProof } from './meteora.mjs';

import { configurationParameters } from './configuration.mjs';
export { configurationParameters };

async function simulate(conn, base64) {
  const transaction = VersionedTransaction.deserialize(Buffer.from(base64, 'base64'));
  const result = await conn.simulateTransaction(transaction, {
    commitment: 'finalized', sigVerify: false, replaceRecentBlockhash: true,
  });
  return { slot: result.context.slot, ok: result.value.err === null, error: result.value.err,
    unitsConsumed: result.value.unitsConsumed, logs: result.value.logs };
}

async function run(action, filename) {
  if (action === 'inspect-config' && filename) return readConfigProof(filename);
  if (!['config','simulate-launch'].includes(action) || !filename) {
    throw new Error('Usage: node mainnet/meteora-operator.mjs config|simulate-launch <public-parameters.json>');
  }
  const input = JSON.parse(await readFile(filename, 'utf8'));
  const conn = await mainnetConnection(input.rpcUrl);
  const client = new DynamicBondingCurveClient(conn, 'finalized');
  if (action === 'simulate-launch') {
    const draft = await buildLaunchTransaction(client, conn, input.template, input.launch);
    const simulation = await simulate(conn, draft.transactionBase64);
    return { mode: 'simulation-only', pool: draft.pool, mint: draft.mint,
      manifest: draft.manifest, memo: draft.memo, simulation };
  }
  const params = configurationParameters(input);
  if (await conn.getAccountInfo(params.config, 'finalized')) throw new Error('Configuration address already exists.');
  const transaction = await client.partner.createConfig2(params);
  const block = await conn.getLatestBlockhash('finalized');
  transaction.feePayer = params.payer;
  transaction.recentBlockhash = block.blockhash;
  const wire = transaction.serialize({ requireAllSignatures:false, verifySignatures:false }).toString('base64');
  return {
    mode: 'unsigned-configuration', network: 'solana-mainnet', config: input.config,
    quoteMint: MAINNET.wbtcMint, cap: input.cap, solanaAllocation: input.solanaAllocation,
    bitcoinAllocation: (BigInt(input.cap) - BigInt(input.solanaAllocation)).toString(),
    decimals: input.curve.token.tokenBaseDecimal, requiredSigners: [input.payer,input.config],
    lastValidBlockHeight: block.lastValidBlockHeight, transactionBase64: wire,
    simulation: await simulate(conn, wire),
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(await run(process.argv[2],process.argv[3]), null, 2)); }
  catch(error) { console.error(error.message); process.exitCode = 1; }
}
