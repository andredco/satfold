import { Buffer } from 'buffer';
import bs58 from 'bs58';
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  ComputeBudgetProgram,
  SystemProgram,
} from '@solana/web3.js';
import {
  TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  AccountLayout,
  getAssociatedTokenAddressSync as ata,
  createAssociatedTokenAccountIdempotentInstruction,
  createInitializeAccount3Instruction,
  createCloseAccountInstruction,
  unpackAccount,
} from '@solana/spl-token';
import { MAINNET, mainnetConnection } from './meteora.mjs';
import { POOL_WBTC, WRAPPED_SOL } from './buy-routes.mjs';

const SWAP = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';
const wsol = new PublicKey(WRAPPED_SOL),
  wbtc = new PublicKey(POOL_WBTC);
const approved = new WeakSet(),
  conversions = new WeakSet();
const check = (ok, msg) => {
  if (!ok) throw Error(msg);
};
export function amountUnits(value, decimals) {
  const text = String(value).trim().replace(/^\./, '0.');
  check(
    Number.isInteger(decimals) && decimals >= 0 && decimals <= 18 && /^(0|[1-9]\d*)(\.\d+)?$/.test(text),
    'Enter a positive decimal amount.',
  );
  const [whole, digits = ''] = text.split('.');
  check(digits.length <= decimals, 'Too many decimal places for this asset.');
  const n = BigInt(whole + digits.padEnd(decimals, '0'));
  check(n > 0n && n <= 18446744073709551615n, 'Amount outside the token range.');
  return n.toString();
}
const positive = (v) =>
  typeof v === 'string' && /^[1-9]\d{0,19}$/.test(v) && BigInt(v) <= 18446744073709551615n;
export function validateJupiterBuild(q, { owner, amountRaw, inputMint, outputMint }) {
  check(
    q.inputMint === inputMint &&
      q.outputMint === outputMint &&
      q.inAmount === amountRaw &&
      q.swapMode === 'ExactIn' &&
      q.slippageBps === 50 &&
      positive(q.outAmount) &&
      positive(q.otherAmountThreshold),
    'Jupiter quote differs from the requested swap.',
  );
  const quoted = BigInt(q.outAmount),
    floor = (quoted * 9950n) / 10000n;
  check(
    BigInt(q.otherAmountThreshold) >= floor && BigInt(q.otherAmountThreshold) <= quoted && floor > 0n,
    'Invalid Jupiter minimum output.',
  );
  const ix = q.swapInstruction,
    bytes = Buffer.from(ix?.data || '', 'base64');
  const tag = bytes.subarray(0, 8).toString('hex'),
    shared = tag === 'd19853937cfed8e9',
    direct = tag === 'bb64facc31c4af14';
  check(ix?.programId === SWAP && (shared || direct), 'This Jupiter instruction version cannot be reviewed.');
  const key = ix.accounts.map((a) => a.pubkey),
    o = new PublicKey(owner),
    source = ata(new PublicKey(inputMint), o).toBase58(),
    dest = ata(new PublicKey(outputMint), o).toBase58();
  const at = shared ? 9 : 8;
  check(
    bytes.length >= at + 22 &&
      bytes.readBigUInt64LE(at) === BigInt(amountRaw) &&
      bytes.readBigUInt64LE(at + 8) === quoted &&
      bytes.readUInt16LE(at + 16) === 50 &&
      bytes.readUInt16LE(at + 18) === 0,
    'The encoded conversion amount, platform fee or slippage changed.',
  );
  const fixed = shared ? [1, 2, 5, 6, 7, 8, 9] : [0, 1, 2, 3, 4, 5, 6];
  check(
    [
      owner,
      source,
      dest,
      inputMint,
      outputMint,
      TOKEN_PROGRAM_ID.toBase58(),
      TOKEN_PROGRAM_ID.toBase58(),
    ].every((address, i) => key[fixed[i]] === address) &&
      ix.accounts[fixed[0]].isSigner &&
      ix.accounts.every((a) => !a.isSigner || a.pubkey === owner),
    'Jupiter selected different wallet token accounts.',
  );
  check(
    !q.tipInstruction && !(q.otherInstructions || []).length,
    'Unexpected additional Jupiter instruction.',
  );
  return { floor: floor.toString(), ix };
}
export async function buildSolConversion({ direction, owner, amountRaw, signal, maxAccounts = 32 }) {
  check(
    (direction === 'buy' || direction === 'sell') && positive(amountRaw),
    'Choose an exact conversion amount.',
  );
  owner = new PublicKey(owner).toBase58();
  const inputMint = direction === 'buy' ? WRAPPED_SOL : POOL_WBTC,
    outputMint = direction === 'buy' ? POOL_WBTC : WRAPPED_SOL;
  const query = new URLSearchParams({
    inputMint,
    outputMint,
    amount: amountRaw,
    taker: owner,
    slippageBps: '50',
    maxAccounts: String(maxAccounts),
  });
  const response = await fetch('https://api.jup.ag/swap/v2/build?' + query, {
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(18000)]) : AbortSignal.timeout(18000),
    cache: 'no-store',
  });
  if (!response.ok)
    throw Error(
      response.status === 429
        ? 'Jupiter is rate-limiting swaps. Try again shortly.'
        : 'No convertible Jupiter route for this amount.',
    );
  const q = await response.json(),
    { floor, ix } = validateJupiterBuild(q, { owner, amountRaw, inputMint, outputMint });
  const conn = await mainnetConnection(MAINNET.rpc, signal);
  const payer = new PublicKey(owner),
    walletWsol = ata(wsol, payer);
  const tables = Object.keys(q.addressesByLookupTableAddress || {});
  check(tables.length <= 12, 'Too many lookup tables in the route.');
  const lookups = await Promise.all(
    tables.map((k) => conn.getAddressLookupTable(new PublicKey(k), { commitment: 'confirmed' })),
  );
  check(
    lookups.every((x) => x.value && x.value.isActive()),
    'A route lookup table is unavailable.',
  );
  const uniqueSeed = Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
  const temporary = await PublicKey.createWithSeed(payer, uniqueSeed, TOKEN_PROGRAM_ID);
  const rent = await conn.getMinimumBalanceForRentExemption(AccountLayout.span, 'confirmed');
  const lamports = BigInt(rent) + (direction === 'buy' ? BigInt(amountRaw) : 0n);
  check(lamports <= BigInt(Number.MAX_SAFE_INTEGER), 'SOL amount is too large for exact wallet accounting.');
  const instructions = [
    SystemProgram.createAccountWithSeed({
      fromPubkey: payer,
      newAccountPubkey: temporary,
      basePubkey: payer,
      seed: uniqueSeed,
      lamports: Number(lamports),
      space: AccountLayout.span,
      programId: TOKEN_PROGRAM_ID,
    }),
    createInitializeAccount3Instruction(temporary, wsol, payer),
  ];
  // Build funding and cleanup locally. A temporary wrapped-SOL account isolates a user's existing WSOL.
  const rentAccounts = [ata(wbtc, payer)];
  const routeMints = new Set(
    (q.routePlan || []).flatMap((h) => [h.swapInfo?.inputMint, h.swapInfo?.outputMint]),
  );
  instructions.push(createAssociatedTokenAccountIdempotentInstruction(payer, rentAccounts[0], payer, wbtc));
  for (const setup of q.setupInstructions || []) {
    if (setup.programId !== ASSOCIATED_TOKEN_PROGRAM_ID.toBase58()) continue;
    const k = setup.accounts,
      m = k[3]?.pubkey;
    if (m === WRAPPED_SOL || m === POOL_WBTC) continue;
    check(
      routeMints.has(m) &&
        k[0].pubkey === owner &&
        k[2].pubkey === owner &&
        k[5]?.pubkey === TOKEN_PROGRAM_ID.toBase58(),
      'Unsupported intermediary token account.',
    );
    const mint = new PublicKey(m),
      address = ata(mint, payer);
    check(
      address.toBase58() === k[1].pubkey && rentAccounts.length < 6,
      'Unexpected intermediary token address.',
    );
    instructions.push(createAssociatedTokenAccountIdempotentInstruction(payer, address, payer, mint));
    rentAccounts.push(address);
  }
  instructions.push(
    new TransactionInstruction({
      programId: new PublicKey(SWAP),
      data: Buffer.from(ix.data, 'base64'),
      keys: ix.accounts.map((a) => ({
        pubkey: a.pubkey === walletWsol.toBase58() ? temporary : new PublicKey(a.pubkey),
        isSigner: a.isSigner,
        isWritable: a.isWritable,
      })),
    }),
    createCloseAccountInstruction(temporary, payer, payer),
  );
  return {
    instructions,
    lookupTables: lookups.map((x) => x.value),
    rentAccounts: rentAccounts.map((k) => k.toBase58()),
    minimumOutRaw: floor,
    quotedOutRaw: q.outAmount,
    inputRaw: amountRaw,
    inputMint,
    outputMint,
    route: (q.routePlan || [])
      .map((h) => h.swapInfo?.label)
      .filter(Boolean)
      .join(' → '),
  };
}
function nativeAmount(a) {
  check(Number.isSafeInteger(a?.lamports || 0), 'Wallet balance exceeds exact RPC precision.');
  return BigInt(a?.lamports || 0);
}
function tokenAmount(a, address, owner) {
  if (!a) return 0n;
  const token = unpackAccount(address, a, TOKEN_PROGRAM_ID);
  check(
    token.owner.equals(owner) && ata(token.mint, owner).equals(address) && token.isInitialized,
    'Unexpected wallet token account.',
  );
  return token.amount;
}
export async function reviewSolanaPlan({
  owner,
  instructions,
  lookupTables = [],
  rentAccounts = [],
  checkDeltas,
  signal,
  details,
}) {
  const conn = await mainnetConnection(MAINNET.rpc, signal),
    payer = new PublicKey(owner);
  const tracked = [...new Set(rentAccounts)].map((k) => new PublicKey(k)),
    addresses = [payer, ...tracked];
  check(tracked.length > 0 && tracked.length <= 12, 'Unbounded wallet simulation.');
  // Screen writable accounts supplied by the route, including remaining CPI accounts.
  // A conversion may touch only the wallet token accounts explicitly reviewed below.
  const listed = new Set(addresses.map((k) => k.toBase58()));
  const otherWritable = new Map();
  for (const ix of instructions)
    for (const k of ix.keys)
      if (k.isWritable && !listed.has(k.pubkey.toBase58())) otherWritable.set(k.pubkey.toBase58(), k.pubkey);
  check(addresses.length + otherWritable.size <= 100, 'Route uses too many writable accounts.');
  const extra = [...otherWritable.values()];
  const checks = [];
  for (let i = 0; i < extra.length; i += 10)
    checks.push(conn.getMultipleAccountsInfoAndContext(extra.slice(i, i + 10), { commitment: 'confirmed' }));
  const snapshots = await Promise.all(checks);
  const before = await conn.getMultipleAccountsInfoAndContext(addresses, {
    commitment: 'confirmed',
    minContextSlot: Math.max(0, ...snapshots.map((s) => s.context.slot)),
  });
  for (const a of snapshots.flatMap((s) => s.value)) {
    if (
      !a ||
      (!a.owner.equals(TOKEN_PROGRAM_ID) && !a.owner.equals(TOKEN_2022_PROGRAM_ID)) ||
      a.data.length < AccountLayout.span
    )
      continue;
    const t = AccountLayout.decode(a.data);
    check(
      !t.owner.equals(payer) && !(t.delegateOption && t.delegate.equals(payer)),
      'Route references another wallet token account.',
    );
  }
  const block = await conn.getLatestBlockhash({
    commitment: 'confirmed',
    minContextSlot: before.context.slot,
  });
  const budget = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 1250000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 2000 }),
  ];
  const msg = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: block.blockhash,
    instructions: [...budget, ...instructions],
  }).compileToV0Message(lookupTables);
  check(msg.header.numRequiredSignatures === 1, 'Unexpected signer in trade.');
  let wire;
  try {
    wire = Buffer.from(new VersionedTransaction(msg).serialize());
  } catch {
    throw Error('This route exceeds Solana’s transaction size. Request a more compact route.');
  }
  check(wire.length <= 1232, 'This route exceeds Solana’s transaction size. Request a more compact route.');
  const [netFee, sim] = await Promise.all([
    conn.getFeeForMessage(msg, 'confirmed'),
    conn.simulateTransaction(VersionedTransaction.deserialize(wire), {
      commitment: 'confirmed',
      sigVerify: false,
      minContextSlot: before.context.slot,
      accounts: { encoding: 'base64', addresses: addresses.map((k) => k.toBase58()) },
    }),
  ]);
  check(
    !sim.value.err,
    'Simulation failed. Check the input balance and SOL for fees and account rent. ' +
      JSON.stringify(sim.value.err || ''),
  );
  const after = sim.value.accounts;
  check(
    after?.length === addresses.length && Number.isSafeInteger(netFee.value),
    'Simulation returned incomplete wallet balances.',
  );
  const deltas = {},
    walletDelta = nativeAmount(after[0]) - nativeAmount(before.value[0]);
  let rent = 0n;
  for (const [i, key] of tracked.entries()) {
    const pre = before.value[i + 1],
      post = after[i + 1]
        ? {
            ...after[i + 1],
            owner: new PublicKey(after[i + 1].owner),
            data: Buffer.from(after[i + 1].data[0], 'base64'),
          }
        : null;
    check(
      post && (!pre || Buffer.from(pre.data.subarray(72)).equals(post.data.subarray(72))),
      'Wallet token permissions changed during simulation.',
    );
    if (!pre) {
      const token = unpackAccount(key, post, TOKEN_PROGRAM_ID);
      check(!token.delegate && !token.closeAuthority && !token.isFrozen, 'Unexpected new token permissions.');
    }
    rent += nativeAmount(post) - nativeAmount(pre);
    deltas[key.toBase58()] = tokenAmount(post, key, payer) - tokenAmount(pre, key, payer);
  }
  const sellMint = details.kind === 'conversion' ? wbtc : new PublicKey(details.mint);
  const allowedDebit = details.direction === 'sell' ? ata(sellMint, payer).toBase58() : null;
  check(
    Object.entries(deltas).every(([address, delta]) => delta >= 0n || address === allowedDebit),
    'Another token balance decreased during simulation.',
  );
  const flow = checkDeltas({ deltas, netSol: walletDelta + rent + BigInt(netFee.value) });
  const review = Object.freeze({
    ...details,
    ...flow,
    owner,
    wire: wire.toString('base64'),
    slot: sim.context.slot,
    ...block,
    solDebitLamports: (-walletDelta).toString(),
    networkFeeLamports: String(netFee.value),
    rentLamports: rent.toString(),
    tracked: tracked.map((k) => k.toBase58()),
  });
  approved.add(review);
  return review;
}
export async function reviewSolConversion(args) {
  const q = await buildSolConversion(args),
    key = ata(wbtc, new PublicKey(args.owner)).toBase58(),
    buy = args.direction === 'buy';
  const review = await reviewSolanaPlan({
    ...args,
    ...q,
    details: {
      kind: 'conversion',
      direction: args.direction,
      inputMint: q.inputMint,
      outputMint: q.outputMint,
      inputRaw: q.inputRaw,
      minimumOutRaw: q.minimumOutRaw,
      quotedOutRaw: q.quotedOutRaw,
      route: q.route,
    },
    checkDeltas: ({ deltas, netSol }) => {
      const received = buy ? deltas[key] : netSol,
        spent = buy ? -netSol : -deltas[key];
      check(
        spent === BigInt(q.inputRaw) && received >= BigInt(q.minimumOutRaw),
        'Simulated conversion differs from the reviewed amounts.',
      );
      return { receivedRaw: String(received), spentRaw: String(spent) };
    },
  });
  conversions.add(review);
  return review;
}
export function readSignedWire(receipt) {
  const bytes = Buffer.from(receipt.wire, 'base64'),
    tx = VersionedTransaction.deserialize(bytes);
  check(
    tx.message.header.numRequiredSignatures === 1 &&
      tx.message.staticAccountKeys[0].toBase58() === receipt.owner &&
      tx.message.recentBlockhash === receipt.blockhash &&
      receipt.signature === bs58.encode(tx.signatures[0]) &&
      ed25519.verify(tx.signatures[0], tx.message.serialize(), tx.message.staticAccountKeys[0].toBytes()),
    'Saved trade signature or message is invalid.',
  );
  return bytes;
}
export function signSolConversion(review, wallet, onSigned) {
  check(conversions.delete(review), 'Review a wallet conversion before signing.');
  return signReviewedPlan(review, wallet, onSigned);
}
export async function signReviewedPlan(review, wallet, onSigned) {
  check(
    approved.delete(review) && wallet.publicKey?.toBase58() === review.owner,
    'Review the trade again with the same wallet.',
  );
  const conn = await mainnetConnection();
  check(
    (await conn.getBlockHeight('confirmed')) < review.lastValidBlockHeight,
    'Review expired. Request a fresh price.',
  );
  const tx = VersionedTransaction.deserialize(Buffer.from(review.wire, 'base64')),
    message = Buffer.from(tx.message.serialize());
  const signed = await wallet.signTransaction(tx);
  check(message.equals(Buffer.from(signed.message.serialize())), 'Wallet changed the reviewed trade.');
  const receipt = {
    ...review,
    signature: bs58.encode(signed.signatures[0]),
    wire: Buffer.from(signed.serialize()).toString('base64'),
  };
  readSignedWire(receipt);
  await onSigned(receipt);
  await submitSolConversion(receipt);
  return receipt;
}
export async function submitSolConversion(receipt, signal) {
  const wire = readSignedWire(receipt),
    conn = await mainnetConnection(MAINNET.rpc, signal);
  const status = await conn.getSignatureStatus(receipt.signature, { searchTransactionHistory: true });
  if (status.value?.err) throw Error('The signed trade failed on Solana.');
  if (status.value) return receipt;
  check(
    (await conn.getBlockHeight('confirmed')) <= receipt.lastValidBlockHeight,
    'The saved transaction expired.',
  );
  const returned = await conn.sendRawTransaction(wire, {
    skipPreflight: false,
    preflightCommitment: 'confirmed',
    maxRetries: 2,
  });
  check(returned === receipt.signature, 'RPC returned a different transaction signature.');
  return receipt;
}
export async function checkSolConversion(receipt, signal) {
  const wire = readSignedWire(receipt),
    conn = await mainnetConnection(MAINNET.rpc, signal);
  const landed = await conn.getTransaction(receipt.signature, {
    commitment: 'finalized',
    maxSupportedTransactionVersion: 0,
  });
  if (!landed) {
    const seen = (await conn.getSignatureStatus(receipt.signature, { searchTransactionHistory: true })).value;
    return {
      status:
        seen?.err && seen.confirmationStatus === 'finalized'
          ? 'failed'
          : !seen && (await conn.getBlockHeight('finalized')) > receipt.lastValidBlockHeight
            ? 'expired'
            : 'pending',
    };
  }
  if (landed.meta?.err) return { status: 'failed' };
  check(
    landed.meta &&
      Buffer.from(landed.transaction.message.serialize()).equals(
        Buffer.from(VersionedTransaction.deserialize(wire).message.serialize()),
      ),
    'Finalized message differs from the saved trade.',
  );
  const m = landed.meta,
    keys = landed.transaction.message.getAccountKeys({
      accountKeysFromLookups: m.loadedAddresses || { writable: [], readonly: [] },
    });
  const owner = new PublicKey(receipt.owner);
  const outputMint =
    receipt.direction === 'buy' ? (receipt.kind === 'conversion' ? POOL_WBTC : receipt.mint) : WRAPPED_SOL;
  let received;
  if (outputMint !== WRAPPED_SOL) {
    const dst = ata(new PublicKey(outputMint), owner).toBase58();
    const amount = (rows) =>
      BigInt(
        rows?.find(
          (x) =>
            x.mint === outputMint &&
            x.owner === receipt.owner &&
            keys.get(x.accountIndex)?.toBase58() === dst,
        )?.uiTokenAmount.amount || '0',
      );
    received = amount(m.postTokenBalances) - amount(m.preTokenBalances);
  } else {
    let rent = 0n;
    for (let i = 1; i < keys.length; i++)
      if ((receipt.tracked || []).includes(keys.get(i).toBase58()))
        rent += nativeAmount({ lamports: m.postBalances[i] }) - nativeAmount({ lamports: m.preBalances[i] });
    received =
      nativeAmount({ lamports: m.postBalances[0] }) -
      nativeAmount({ lamports: m.preBalances[0] }) +
      BigInt(m.fee) +
      rent;
  }
  check(received >= BigInt(receipt.minimumOutRaw), 'Finalized output falls below the reviewed minimum.');
  return {
    status: 'finalized',
    receivedRaw: String(received),
    walletDeltaLamports: String(
      nativeAmount({ lamports: m.postBalances[0] }) - nativeAmount({ lamports: m.preBalances[0] }),
    ),
    networkFeeLamports: String(m.fee),
    slot: landed.slot,
  };
}
