// Wallet authoring for an operator-pinned mainnet profile. Reading recovery state never sends a transaction.
import { Buffer } from 'buffer';
import bs58 from 'bs58';
import { Keypair, PublicKey, Transaction } from '@solana/web3.js';
import { AccountLayout } from '@solana/spl-token';
import { firstBuyUnits, formatFirstBuy, fundingForLaunch, loadFunding, lockFunding } from './creator-first-buy.mjs';
import { createOwnerKey } from '../client/crypto-browser.mjs';
import { MAINNET, getMainnetTemplate, getMainnetTemplateByConfig, prepareLaunch } from './meteora.mjs';
import { isAttestedProfile, LEGACY_PROFILE } from './preset.mjs';
import { signGenesisAuthorization, verifyGenesisAuthorization, checkWireBinding } from './launch-attestation.mjs';
import { encodeLaunchInscription, validateManifest, verifyLaunchTransaction } from './profile.mjs';

const fundingReviews = new WeakMap();
const receiptPrefix = 'kilnmark:dbc-mainnet:signed:';
function check(condition, message) {
  if (!condition) throw Error(message);
}
async function rpc(method, params) {
  const response = await fetch(MAINNET.rpc, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(18000),
  });
  check(response.ok, 'Solana RPC returned HTTP ' + response.status + '.');
  const body = await response.json();
  check(!body.error, body.error?.message || 'Solana RPC rejected the request.');
  return body.result;
}
async function network() {
  check(
    (await rpc('getGenesisHash', [])) === MAINNET.genesisHash,
    'Solana RPC returned a different network.',
  );
}

export function makeLaunchKeys(reservedMint) {
  check(getMainnetTemplate(), 'A reviewed mainnet template is required before preparing launch keys.');
  return { mint: reservedMint ?? Keypair.generate(), ...createOwnerKey() };
}
export { metadataForLaunch } from './token-metadata.mjs';
export function findReceipts(store = localStorage) {
  const receipts = [];
  for (let n = 0; n < store.length; n++) {
    const key = store.key(n);
    if (!key?.startsWith(receiptPrefix)) continue;
    try {
      const item = JSON.parse(store.getItem(key));
      if (key === receiptPrefix + item.signature && (isAttestedProfile(item.manifest?.protocol) || item.manifest?.protocol === LEGACY_PROFILE))
        receipts.push(item);
    } catch {
      /* A corrupt entry cannot authorize a transaction. */
    }
  }
  return receipts.sort((a, b) => Number(b.created) - Number(a.created));
}
function validateSigned(receipt) {
  const bytes = Buffer.from(receipt.wire, 'base64');
  check(bytes.length <= 1232 && bytes.toString('base64') === receipt.wire, 'Invalid transaction encoding.');
  const tx = Transaction.from(bytes);
  check(
    tx.verifySignatures() && tx.signature && bs58.encode(tx.signature) === receipt.signature,
    'Saved transaction signatures differ.',
  );
  check(
    tx.feePayer?.toBase58() === receipt.manifest.creator && tx.recentBlockhash === receipt.blockhash,
    'Saved payer or blockhash differs.',
  );
  const memo = tx.instructions.filter(
    (i) => i.programId.toBase58() === 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
  );
  const { memo: authenticatedMemo, digest } = validateManifest(receipt.manifest);
  if (isAttestedProfile(receipt.manifest.protocol)) {
    verifyGenesisAuthorization(receipt.manifest.owner, digest, receipt.signature, receipt.authorization,receipt.manifest.protocol);
    checkWireBinding(bytes, receipt.signature, receipt.authorization.solanaWireDigest);
  }
  check(
    memo.length === 1 &&
      receipt.memo === authenticatedMemo &&
      memo[0].data.toString('utf8') === authenticatedMemo,
    'Saved commitment differs.',
  );
  return tx;
}
export async function reviewFundingCapacity(input, signer, keys, conversion) {
  check(conversion.owner === signer && conversion.inputRaw === firstBuyUnits(input.firstBuySol,9,'SOL').toString() &&
    conversion.outputMint === MAINNET.wbtcMint, 'Conversion quote differs from this SOL first buy.');
  const launch = { ...input, firstBuySol:'0', creator:signer, mint:keys.mint.publicKey.toBase58(), owner:keys.owner };
  // Validate both the smallest protected fill and largest DBC input. No WBTC has been acquired yet.
  const [zero, high, rent, balance] = await Promise.all([
    reviewLaunch({ ...launch, firstBuyWbtc:'0' },signer,keys),
    prepareLaunch({ ...launch, firstBuyWbtc:formatFirstBuy(conversion.quotedOutRaw,8), fundingMinimumWbtcRaw:conversion.minimumOutRaw }),
    rpc('getMinimumBalanceForRentExemption',[AccountLayout.span,{commitment:'confirmed'}]),
    rpc('getBalance',[signer,{commitment:'confirmed'}]),
  ]);
  check(zero.manifest.config === high.manifest.config && zero.manifest.configHash === high.manifest.configHash,
    'The selected configuration changed while reviewing funding.');
  check(Number.isSafeInteger(rent) && Number.isSafeInteger(balance.value) &&
    /^\d+$/.test(conversion.solDebitLamports), 'Could not verify available SOL for this launch.');
  const launchReserve = BigInt(zero.simulatedCostLamports) + BigInt(rent);
  check(BigInt(balance.value) >= launchReserve + BigInt(conversion.solDebitLamports),
    'This wallet needs enough SOL for the conversion, launch, token-account rent and network fees.');
  return { launchReserve:launchReserve.toString(), minimumBaseOut:high.fundingMinimumBaseOut,
    firstBuyEstimate:high.firstBuyEstimate, capWbtc:high.firstBuyWbtc };
}

export async function reviewLaunch(input, signer, keys) {
  check(getMainnetTemplate(), 'A reviewed mainnet template is required.');
  if(input.bitcoinInventory) {
    const { readLaunchInventory } = await import('./launch-inventory.mjs');
    await readLaunchInventory({mint:keys.mint.publicKey.toBase58(),bitcoinInventory:input.bitcoinInventory,bitcoinInventoryCheckpoint:input.bitcoinInventoryCheckpoint},{requireUnspent:true});
  }
  let funding;
  if (firstBuyUnits(input.firstBuySol,9,'SOL') > 0n) {
    check(input.fundingIntent?.id === input.fundingId, 'This first buy needs its saved SOL funding intent.');
    const record = loadFunding(input.fundingIntent);
    check(record && record.intent.owner === signer && record.intent.inputRaw === firstBuyUnits(input.firstBuySol,9,'SOL').toString(),
      'This first buy needs a finalized SOL conversion for its issuing wallet.');
    const { checkSolConversion } = await import('./sol-conversion.mjs');
    funding = fundingForLaunch(record, await checkSolConversion(record.receipt));
  }
  await network();
  const draft = await prepareLaunch({
    ...input,
    ...(funding && { firstBuyWbtc:funding.firstBuyWbtc }),
    creator: new PublicKey(signer).toBase58(),
    mint: keys.mint.publicKey.toBase58(),
    owner: keys.owner,
  });
  if (funding) check(draft.manifest.config === input.fundingIntent.config && draft.manifest.configHash === input.fundingIntent.configHash, 'Funding belongs to a different launch configuration.');
  const tx = Transaction.from(Buffer.from(draft.transactionBase64, 'base64'));
  check(tx.feePayer.equals(new PublicKey(signer)), 'Unexpected fee payer.');
  const message = Buffer.from(tx.serializeMessage()).toString('base64');
  const [before, fee] = await Promise.all([
    rpc('getBalance', [signer, { commitment: 'confirmed' }]),
    rpc('getFeeForMessage', [message, { commitment: 'confirmed' }]),
  ]);
  check(
    Number.isSafeInteger(fee.value) && Number.isSafeInteger(before.value),
    'A network fee or wallet balance could not be determined safely.',
  );
  const simulation = await rpc('simulateTransaction', [
    draft.transactionBase64,
    {
      encoding: 'base64',
      commitment: 'confirmed',
      sigVerify: false,
      minContextSlot: before.context.slot,
      accounts: { encoding: 'base64', addresses: [signer] },
    },
  ]);
  check(
    !simulation.value.err,
    'Simulation failed: ' +
      JSON.stringify(simulation.value.err) +
      '. Check SOL for rent and the WBTC balance for an optional buy.',
  );
  const after = simulation.value.accounts?.[0]?.lamports;
  check(
    Number.isSafeInteger(after) && after <= before.value,
    'The simulated SOL cost was unavailable or inconsistent. Refresh the review.',
  );
  check(
    [
      draft.poolCreationFeeLamports,
      draft.initialFeeNumerator,
      draft.feeDenominator,
      draft.firstBuyEstimate,
      draft.minimumBaseOut,
    ].every((value) => typeof value === 'string' && /^\d+$/.test(value)),
    'The launch template did not return complete fee and purchase terms.',
  );
  const totalLamports = String(before.value - after);
  check(
    Number.isInteger(draft.creatorTradingFeePercentage) && draft.creatorTradingFeePercentage >= 0 && draft.creatorTradingFeePercentage <= 100,
    'The creator share of trading fees could not be verified.',
  );
  check(
    BigInt(totalLamports) >= BigInt(fee.value) + BigInt(draft.poolCreationFeeLamports),
    'Wallet balance changed during simulation. Refresh the review.',
  );
  const review = {
    ...draft,
    ...(funding && { firstBuyFunding:funding }),
    simulationSlot: simulation.context.slot,
    networkFeeLamports: String(fee.value),
    simulatedCostLamports: totalLamports,
  };
  if (funding) fundingReviews.set(review, JSON.stringify(review));
  return review;
}
export async function findOpenFundedLaunch(id, store=localStorage) {
  for (const receipt of findReceipts(store).filter(r => r.firstBuyFunding?.fundingId === id)) {
    const state=await inspectReceipt(receipt);
    if (!['failed','expired'].includes(state.state)) return { receipt, state };
    if (state.state === 'expired') {
      const account=await rpc('getAccountInfo',[receipt.manifest.mint,{encoding:'base64',commitment:'finalized',dataSlice:{offset:0,length:0}}]);
      check(account.value === null,'The issued mint already exists. Recover the original receipt before continuing.');
    }
  }
  return null;
}
export async function signReviewed(draft, keys, wallet, store = localStorage) {
  const id = draft.firstBuyFunding?.fundingId;
  if (id || fundingReviews.has(draft)) check(fundingReviews.get(draft) === JSON.stringify(draft), 'Refresh the exact funded launch review before signing.');
  if (!id) return signLaunch(draft, keys, wallet, store);
  return lockFunding(id,async()=>{
    check(!await findOpenFundedLaunch(id,store),'A launch using this conversion is already signed. Resume its existing receipt.');
    return signLaunch(draft, keys, wallet, store);
  });
}
async function signLaunch(draft, keys, wallet, store) {
  check(isAttestedProfile(draft.manifest.protocol), 'New issues require the attested Satfold genesis profile.');
  check(draft.manifest.owner === keys.owner, 'The saved ownership key differs from the reviewed genesis.');
  const template = getMainnetTemplateByConfig(draft.manifest.config, draft.manifest.configHash);
  check(
    template && template.config === draft.manifest.config && template.configHash === draft.manifest.configHash,
    'The reviewed mainnet template changed.',
  );
  check(wallet.publicKey?.toBase58() === draft.manifest.creator, 'Reconnect the wallet used for the review.');
  await network();
  const height = await rpc('getBlockHeight', [{ commitment: 'confirmed' }]);
  check(
    height < draft.lastValidBlockHeight,
    'The review expired. Review a fresh blockhash and cost estimate.',
  );
  if(draft.manifest.bitcoinInventory) {
    const { assertInventoryUnspent }=await import('./launch-inventory.mjs');
    await assertInventoryUnspent(draft.manifest.bitcoinInventory);
  }
  const tx = Transaction.from(Buffer.from(draft.transactionBase64, 'base64'));
  tx.partialSign(keys.mint);
  const message = Buffer.from(tx.serializeMessage());
  const signed = await wallet.signTransaction(tx);
  check(
    Buffer.from(signed.serializeMessage()).equals(message),
    'Wallet changed the transaction after review.',
  );
  const signature = bs58.encode(signed.signature);
  const signedWire = Buffer.from(signed.serialize());
  const authorization = signGenesisAuthorization(keys.ownerBackup, validateManifest(draft.manifest).digest, signature, signedWire,draft.manifest.protocol);
  const receipt = {
    version: 2, authorization,
    created: Date.now(),
    signature,
    wire: signedWire.toString('base64'),
    manifest: draft.manifest,
    memo: draft.memo,
    firstBuyWbtc: draft.firstBuyWbtc,
    ...(draft.firstBuyFunding && { firstBuyFunding:draft.firstBuyFunding }),
    minimumBaseOut: draft.minimumBaseOut,
    blockhash: signed.recentBlockhash,
    lastValidBlockHeight: draft.lastValidBlockHeight,
  };
  validateSigned(receipt);
  // Persist before the first send. A network timeout cannot accidentally cause a second issuance.
  const key = receiptPrefix + signature;
  store.setItem(key, JSON.stringify(receipt));
  check(
    JSON.parse(store.getItem(key))?.signature === signature,
    'Recovery storage unavailable. The transaction was not sent.',
  );
  return receipt;
}
// The finalized RPC token-balance arrays report actual wallet deltas independently of the launch draft.
export function finalizedWalletDeltas(tx, creator, baseMint) {
  if (!Array.isArray(tx.meta?.preTokenBalances) || !Array.isArray(tx.meta?.postTokenBalances)) return null;
  function balance(rows, mint) {
    return rows
      .filter((row) => row.owner === creator && row.mint === mint)
      .reduce((sum, row) => sum + BigInt(row.uiTokenAmount.amount), 0n);
  }
  function delta(mint) {
    return String(balance(tx.meta.postTokenBalances, mint) - balance(tx.meta.preTokenBalances, mint));
  }
  return { base: delta(baseMint), wbtc: delta(MAINNET.wbtcMint), feeLamports: String(tx.meta.fee) };
}
export async function inspectReceipt(receipt) {
  validateSigned(receipt);
  await network();
  const status = (
    await rpc('getSignatureStatuses', [[receipt.signature], { searchTransactionHistory: true }])
  ).value[0];
  if (status?.err)
    return { state: 'failed', detail: 'The transaction failed on Solana. Examine its explorer record.' };
  if (status?.confirmationStatus === 'finalized') {
    const tx = await rpc('getTransaction', [
      receipt.signature,
      { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 0 },
    ]);
    if (!tx)
      return {
        state: 'pending',
        detail: 'Finalized status observed; transaction history is not available yet.',
      };
    check(tx.slot === status.slot, 'The status slot and transaction slot differ.');
    verifyLaunchTransaction(receipt.manifest, receipt.signature, tx);
    return {
      state: 'finalized',
      slot: tx.slot,
      walletDeltas: finalizedWalletDeltas(tx, receipt.manifest.creator, receipt.manifest.mint),
      content: encodeLaunchInscription(receipt.manifest, receipt.signature, receipt.authorization),
    };
  }
  if (status)
    return { state: 'pending', detail: 'Solana has seen this signature. Awaiting finalized commitment.' };
  const height = await rpc('getBlockHeight', [{ commitment: 'finalized' }]);
  return height > receipt.lastValidBlockHeight
    ? {
        state: 'expired',
        detail:
          'The blockhash expired and this RPC has no signature record. Check the explorer before starting a separate launch.',
      }
    : { state: 'unconfirmed', detail: 'The signed transaction can still be submitted unchanged.' };
}
export function canSubmitReceipt(receipt, store = localStorage) {
  const saved = JSON.parse(store.getItem(receiptPrefix + receipt.signature) || 'null');
  return !!saved && saved.wire === receipt.wire && saved.memo === receipt.memo;
}
export async function sendReceipt(receipt) {
  check(
    canSubmitReceipt(receipt),
    'Only the original signing browser can submit or retry this transaction. This imported recovery file supports proof retrieval.',
  );
  const template = getMainnetTemplateByConfig(receipt.manifest.config, receipt.manifest.configHash);
  check(
    template &&
      template.config === receipt.manifest.config &&
      template.configHash === receipt.manifest.configHash,
    'The operator has not enabled this reviewed mainnet template.',
  );
  const current = await inspectReceipt(receipt);
  if (current.state !== 'unconfirmed') return current;
  if (receipt.manifest.bitcoinInventory) {
    const { readLaunchInventory } = await import('./launch-inventory.mjs');
    await readLaunchInventory(receipt.manifest, {requireUnspent:true});
  }
  const signature = await rpc('sendTransaction', [
    receipt.wire,
    { encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 3 },
  ]);
  check(
    signature === receipt.signature,
    'Solana RPC returned a different signature. Check the original receipt.',
  );
  return {
    state: 'pending',
    detail: 'Submitted to Solana mainnet. Check finality before inscribing on Bitcoin.',
  };
}
