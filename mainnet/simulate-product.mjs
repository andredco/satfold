// A read-only acceptance run. It serializes empty signature slots and uses only simulateTransaction.
import { generateKeyPairSync } from 'node:crypto';
import assert from 'node:assert/strict';
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import {
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
  unpackAccount,
  unpackMint,
} from '@solana/spl-token';
import { DynamicBondingCurveClient, deriveDbcTokenVaultAddress } from '@meteora-ag/dynamic-bonding-curve-sdk';
import { MAINNET, mainnetConnection, buildLaunchTransaction, decodeConfigProof } from './meteora.mjs';
import { policyFromFields } from './operator-policy.mjs';
import { MAINNET_SUPPLY, INVENTORY_PROFILE } from './preset.mjs';
import { configurationParameters } from './configuration.mjs';
import { firstBuyUnits, formatFirstBuy } from './creator-first-buy.mjs';
import { reviewSolConversion } from './sol-conversion.mjs';

const conn = await mainnetConnection();
const solBuy = firstBuyUnits(process.argv[4], 9, 'SOL');
const isPayer = (key, account) =>
  account && PublicKey.isOnCurve(key.toBytes()) && account.owner.equals(SystemProgram.programId) &&
  !account.executable && account.data.length === 0 && account.lamports > 0;

async function simulationPayer(address) {
  if (address) {
    const key = new PublicKey(address);
    assert.ok(isPayer(key, await conn.getAccountInfo(key, 'confirmed')), 'Supply a funded system wallet for unsigned simulation.');
    return key;
  }
  // Validator identity accounts are public, recurring fee recipients. A balance check
  // covers account churn without requiring a wallet or another operator to fund a fixture.
  const slot = await conn.getSlot('finalized');
  const leaders = await conn.getSlotLeaders(slot, 128);
  const keys = [...new Map(leaders.map(key => [key.toBase58(), key])).values()];
  for (let offset = 0; offset < keys.length; offset += 10) {
    const batch = keys.slice(offset, offset + 10);
    const accounts = await conn.getMultipleAccountsInfo(batch, 'confirmed');
    const index = batch.findIndex((key, i) =>
      isPayer(key, accounts[i]) && BigInt(accounts[i].lamports) >= 50_000_000n + solBuy,
    );
    if (index >= 0) return batch[index];
  }
  throw Error('No sufficiently funded simulation payer in the sampled leaders. Pass a funded public system wallet address.');
}

const payer = await simulationPayer(process.argv[2]);
const feeBps = Number(process.argv[3] || 300);
const policy = policyFromFields({
  fee: String(feeBps),
  creation: '0',
  share: '0',
  threshold: '0.1',
  migration: '20',
  feeClaimer: payer.toBase58(),
  leftoverReceiver: payer.toBase58(),
});
const client = new DynamicBondingCurveClient(conn, 'finalized');
const conversion =
  solBuy > 0n
    ? await reviewSolConversion({ direction: 'buy', owner: payer.toBase58(), amountRaw: solBuy.toString() })
    : null;
const spend = conversion
  ? BigInt(conversion.receivedRaw) < BigInt(conversion.quotedOutRaw)
    ? conversion.receivedRaw
    : conversion.quotedOutRaw
  : '0';
// Only the public addresses are used. No private key is retained or used to sign.
const config = Keypair.generate().publicKey,
  mint = Keypair.generate().publicKey;
const input = { ...MAINNET_SUPPLY, ...policy, payer: payer.toBase58(), config: config.toBase58() };
const flags = { commitment: 'confirmed', sigVerify: false, replaceRecentBlockhash: true };
const setup = await client.partner.createConfig2(configurationParameters(input));
setup.feePayer = payer;
setup.recentBlockhash = (await conn.getLatestBlockhash('confirmed')).blockhash;
const configTx = VersionedTransaction.deserialize(
  setup.serialize({ requireAllSignatures: false, verifySignatures: false }),
);
const readAccount = (a) => ({ ...a, owner: new PublicKey(a.owner), data: Buffer.from(a.data[0], 'base64') });
const first = await conn.simulateTransaction(configTx, {
  ...flags,
  accounts: { encoding: 'base64', addresses: [config.toBase58()] },
});
assert.equal(first.value.err, null, JSON.stringify(first.value.logs));
const configAccount = readAccount(first.value.accounts[0]);
const proof = decodeConfigProof(client, config, configAccount, first.context.slot);
assert.equal(proof.feeBps, feeBps);
const template = { ...MAINNET_SUPPLY, config: proof.config, configHash: proof.configHash, feeBps };
const owner = generateKeyPairSync('ml-dsa-44')
  .publicKey.export({ type: 'spki', format: 'der' })
  .toString('base64');
// Construct the very same issuer instruction using the just-simulated configuration bytes.
// The acceptance transaction below creates the account again, directly in the RPC's simulated bank.
const addressReader = new Connection(MAINNET.rpc, 'finalized');
const realGet = addressReader.getAccountInfo.bind(addressReader);
addressReader.getAccountInfo = (key, ...rest) =>
  key.equals(config) ? Promise.resolve(configAccount) : realGet(key, ...rest);
const launch = await buildLaunchTransaction(
  new DynamicBondingCurveClient(addressReader, 'finalized'),
  addressReader,
  template,
  {
    name: 'Satfold acceptance',
    symbol: 'SATTEST',
    mint: mint.toBase58(),
    creator: payer.toBase58(),
    owner,
    // Only the v3 memo format is exercised here. These sentinel hashes identify
    // no Bitcoin inventory or checkpoint and never enter a public transaction.
    bitcoinInventory: '0'.repeat(64) + ':0',
    bitcoinInventoryCheckpoint: '0'.repeat(64),
    feeBps,
    firstBuyWbtc: formatFirstBuy(spend, 8),
    slippageBps: 50,
    metadataUri: conversion ? '' : 'https://example.com/satfold-acceptance.json',
  },
);
assert.equal(launch.manifest.protocol, INVENTORY_PROFILE);
assert.match(launch.memo, /^satfold\/dbc-3 genesis [0-9a-f]{64}$/);
const publish = Transaction.from(Buffer.from(launch.transactionBase64, 'base64'));
const msg = new TransactionMessage({
  payerKey: payer,
  recentBlockhash: setup.recentBlockhash,
  instructions: [...setup.instructions, ...publish.instructions],
});
const lookupKeys = conversion
  ? VersionedTransaction.deserialize(Buffer.from(conversion.wire, 'base64')).message.addressTableLookups.map(
      (x) => x.accountKey,
    )
  : [];
const lookups = (await Promise.all(lookupKeys.map((key) => conn.getAddressLookupTable(key))))
  .map((x) => x.value)
  .filter(Boolean);
const tx = new VersionedTransaction(msg.compileToV0Message(lookups));
assert.ok(tx.serialize().length <= 1232, 'Combined packet exceeds 1,232 bytes: ' + tx.serialize().length);
const [setupFee, launchFee, combinedFee] = await Promise.all(
  [setup.compileMessage(), publish.compileMessage(), tx.message].map(message =>
    conn.getFeeForMessage(message, 'confirmed').then(result => {
      assert.ok(Number.isSafeInteger(result.value) && result.value > 0, 'RPC could not price the message.');
      return result.value;
    }),
  ),
);
const pool = new PublicKey(launch.pool),
  vault = deriveDbcTokenVaultAddress(pool, mint);
const addresses = [config, mint, pool, vault, payer, new PublicKey(MAINNET.wbtcMint)].map((k) =>
  k.toBase58(),
);
const receivedAta = getAssociatedTokenAddressSync(mint, payer);
const quoteAta = getAssociatedTokenAddressSync(new PublicKey(MAINNET.wbtcMint), payer);
const beforeQuote = conversion
  ? unpackAccount(quoteAta, await conn.getAccountInfo(quoteAta, 'confirmed'), TOKEN_PROGRAM_ID).amount
  : 0n;
if (conversion) addresses.push(receivedAta.toBase58(), quoteAta.toBase58());
const balance = await conn.getBalanceAndContext(payer, 'confirmed');
const sim = await conn.simulateTransaction(tx, {
  ...flags,
  minContextSlot: balance.context.slot,
  accounts: { encoding: 'base64', addresses },
});
assert.equal(sim.value.err, null, JSON.stringify(sim.value.logs));
const [c, m, p, v, after, quoteAccount, receiver, source] = sim.value.accounts.map(readAccount);
const combinedDebit = balance.value - after.lamports;
const configDebit = configAccount.lamports + setupFee;
const issuanceDebit = combinedDebit - combinedFee - configAccount.lamports + launchFee;
assert.ok(issuanceDebit >= launchFee, 'RPC reported an inconsistent simulated wallet debit.');
const verifiedConfig = decodeConfigProof(client, config, c, sim.context.slot);
const wrappedBitcoin = unpackMint(new PublicKey(MAINNET.wbtcMint), quoteAccount, TOKEN_PROGRAM_ID);
assert.ok(wrappedBitcoin.isInitialized && wrappedBitcoin.decimals === 8);
const minted = unpackMint(mint, m, TOKEN_PROGRAM_ID),
  baseAccount = unpackAccount(vault, v, TOKEN_PROGRAM_ID);
const poolState = client.program.coder.accounts.decode('virtualPool', p.data).poolState;
assert.ok(
  p.owner.equals(new PublicKey(MAINNET.dbcProgram)) &&
    poolState.config.equals(config) &&
    poolState.baseMint.equals(mint),
);
assert.ok(poolState.baseVault.equals(vault) && baseAccount.mint.equals(mint));
assert.ok(
  verifiedConfig.configHash === proof.configHash &&
    verifiedConfig.feeBps === feeBps &&
    verifiedConfig.quoteMint === MAINNET.wbtcMint,
);
assert.ok(
  minted.mintAuthority === null &&
    minted.freezeAuthority === null &&
    minted.decimals === MAINNET_SUPPLY.decimals,
);
const bought = conversion ? unpackAccount(receivedAta, receiver, TOKEN_PROGRAM_ID).amount : 0n;
if (conversion) {
  assert.ok(bought >= BigInt(launch.minimumBaseOut));
  assert.equal(beforeQuote - unpackAccount(quoteAta, source, TOKEN_PROGRAM_ID).amount, BigInt(spend));
}
assert.ok(
  minted.supply.toString() === MAINNET_SUPPLY.solanaAllocation &&
    baseAccount.amount + bought === minted.supply,
);
console.log(
  JSON.stringify(
    {
      status: 'unsigned-simulation-only',
      network: 'solana-mainnet-beta',
      genesisHash: MAINNET.genesisHash,
      slot: sim.context.slot,
      signature: null,
      profile: INVENTORY_PROFILE,
      ownerAuthorization:
        'Pending the signed Solana transaction. This unsigned simulation has no genesis signature.',
      broadcast: false,
      payer: payer.toBase58(),
      config: config.toBase58(),
      configHash: proof.configHash,
      pool: pool.toBase58(),
      mint: mint.toBase58(),
      quoteMint: MAINNET.wbtcMint,
      baseVault: vault.toBase58(),
      baseVaultAmount: baseAccount.amount.toString(),
      mintSupply: minted.supply.toString(),
      mintAuthority: minted.mintAuthority,
      freezeAuthority: minted.freezeAuthority,
      supply: MAINNET_SUPPLY,
      bitcoinRegistration:
        'The v3 Solana memo commits to synthetic, all-zero Bitcoin inventory and checkpoint fields. This simulation creates no Bitcoin anchor or inscription. The separate Bitcoin regtest settlement vector exercises transfers.',
      quoteMintDecimals: wrappedBitcoin.decimals,
      simulationPolicy: 'Example choices for this test only; the payer stands in for both recipients.',
      memo: launch.memo,
      dbcFeeBps: verifiedConfig.feeBps,
      graduatedFeeBps: verifiedConfig.feeBps,
      fixedTradingFee: true,
      poolCreationFeeLamports: proof.poolCreationFeeLamports,
      creatorSharePercent: proof.creatorTradingFeePercentage,
      feeClaimer: proof.feeClaimer,
      simulatedDebitLamports: combinedDebit,
      separateTransactionEstimateLamports: {
        oneReusableFeeTier: configDebit,
        feeTierNetworkFee: setupFee,
        eachNewToken: issuanceDebit,
        tokenNetworkFee: launchFee,
        firstTierAndToken: configDebit + issuanceDebit,
      },
      computeUnits: sim.value.unitsConsumed,
      wireBytes: tx.serialize().length,
      lookupTables: lookups.map((t) => t.key.toBase58()),
      ...(conversion && {
        creatorFirstBuy: {
          conversionSlot: conversion.slot,
          conversionWire: conversion.wire,
          solInputLamports: solBuy.toString(),
          conversionMinimumWbtc: conversion.minimumOutRaw,
          conversionQuotedWbtc: conversion.quotedOutRaw,
          simulatedWbtcReceived: conversion.receivedRaw,
          wbtcInput: spend,
          minimumTokenOutput: launch.minimumBaseOut,
          simulatedTokenOutput: bought.toString(),
          note: 'Two independent unsigned RPC simulations. The second uses the public payer’s preexisting WBTC and the amount observed in the first simulation.',
        },
      }),
      instructions: [
        'Meteora create_config2',
        'Meteora initialize_virtual_pool_with_spl_token',
        ...(conversion ? ['Meteora creator first buy'] : []),
        'Solana Memo',
      ],
      protocolLog: sim.value.logs?.filter(
        (s) => s.includes('Instruction:') && /[Cc]onfig|[Pp]ool|[Mm]int|[Aa]uthority|[Mm]emo/.test(s),
      ),
    },
    null,
    2,
  ),
);
