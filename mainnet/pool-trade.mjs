import { Buffer } from 'buffer';
import BN from 'bn.js';
import bs58 from 'bs58';
import { PublicKey, Transaction, VersionedTransaction } from '@solana/web3.js';
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID, unpackAccount } from '@solana/spl-token';
import { DynamicBondingCurveClient, SwapMode } from '@meteora-ag/dynamic-bonding-curve-sdk';
import { MAINNET, mainnetConnection, readWbtcQuote } from './meteora.mjs';
import { getMainnetTemplateByConfig } from './template.mjs';
import { getVerifiedLaunch } from './registry.mjs';

const signable = new WeakSet();
const receiptPrefix = 'satfold:pool-buy:';
const fail = (message) => {
  throw Error(message);
};

function tokenBalance(address, data, mint, owner) {
  if (!data) return 0n;
  const record = unpackAccount(address, data, TOKEN_PROGRAM_ID);
  if (!record.mint.equals(mint) || !record.owner.equals(owner) || !record.isInitialized)
    fail('The Solana token account differs from the expected wallet or mint.');
  return record.amount;
}

export function checkPoolQuote(entry, quote) {
  if (
    quote.pool !== entry.pool ||
    quote.baseMint !== entry.mint ||
    quote.quoteMint !== MAINNET.wbtcMint ||
    quote.config !== entry.config ||
    quote.configHash !== entry.configHash ||
    quote.baseDecimals !== entry.decimals
  )
    fail('Meteora returned a different pool, mint or configuration than the Bitcoin registration.');
  if (BigInt(quote.minimumAmountOut) <= 0n || BigInt(quote.minimumAmountOut) > BigInt(quote.amountOut))
    fail('Choose an amount with a positive minimum token delivery.');
}

// Read-only. A caller may use a public address to reproduce the simulation without a wallet.
export async function simulatePoolBuy(entry, wbtcAmount, ownerAddress, signal) {
  const quote = await readWbtcQuote(entry.pool, wbtcAmount, { slippageBps: 50, signal });
  checkPoolQuote(entry, quote);
  const owner = new PublicKey(ownerAddress),
    mint = new PublicKey(entry.mint),
    wbtc = new PublicKey(MAINNET.wbtcMint);
  const spend = getAssociatedTokenAddressSync(wbtc, owner),
    receive = getAssociatedTokenAddressSync(mint, owner);
  const conn = await mainnetConnection(MAINNET.rpc, signal);
  const sdk = new DynamicBondingCurveClient(conn, 'confirmed');
  const tx = await sdk.pool.swap2({
    owner,
    pool: new PublicKey(entry.pool),
    swapBaseForQuote: false,
    referralTokenAccount: null,
    swapMode: SwapMode.ExactIn,
    amountIn: new BN(quote.amountIn),
    minimumAmountOut: new BN(quote.minimumAmountOut),
  });
  const block = await conn.getLatestBlockhash({ commitment: 'confirmed', minContextSlot: quote.slot });
  tx.recentBlockhash = block.blockhash;
  tx.feePayer = owner;
  const message = tx.compileMessage();
  if (message.header.numRequiredSignatures !== 1 || !message.accountKeys[0].equals(owner))
    fail('Unexpected signer in the Meteora swap.');
  const wire = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
  const [before, fee] = await Promise.all([
    conn.getMultipleAccountsInfoAndContext([owner, spend, receive], {
      commitment: 'confirmed',
      minContextSlot: quote.slot,
    }),
    conn.getFeeForMessage(message, 'confirmed'),
  ]);
  const [wallet, input, output] = before.value;
  const oldInput = tokenBalance(spend, input, wbtc, owner),
    oldOutput = tokenBalance(receive, output, mint, owner);
  if (oldInput < BigInt(quote.amountIn))
    fail('Fund this Solana wallet with the quoted WBTC, then review the pool trade.');
  if (!wallet || !Number.isSafeInteger(wallet.lamports) || !Number.isSafeInteger(fee.value))
    fail('The SOL balance or network fee could not be read.');
  const sim = await conn.simulateTransaction(VersionedTransaction.deserialize(wire), {
    sigVerify: false,
    commitment: 'confirmed',
    minContextSlot: before.context.slot,
    accounts: { encoding: 'base64', addresses: [owner, spend, receive].map((key) => key.toBase58()) },
  });
  if (sim.value.err)
    fail('Swap simulation failed. Check your WBTC and SOL balances and request a fresh price.');
  const after = sim.value.accounts;
  if (!after?.[0] || !after[1] || !after[2]) fail('The simulation returned incomplete post-trade balances.');
  const simulatedAccount = (data) => ({
    ...data,
    owner: new PublicKey(data.owner),
    data: Buffer.from(data.data[0], 'base64'),
  });
  const spent = oldInput - tokenBalance(spend, simulatedAccount(after[1]), wbtc, owner);
  const received = tokenBalance(receive, simulatedAccount(after[2]), mint, owner) - oldOutput;
  const solDebit = wallet.lamports - after[0].lamports;
  if (
    spent !== BigInt(quote.amountIn) ||
    received < BigInt(quote.minimumAmountOut) ||
    !Number.isSafeInteger(solDebit) ||
    solDebit < fee.value
  )
    fail('Simulated wallet balances differ from the quote. Refresh the trade.');
  return Object.freeze({
    quote: Object.freeze(quote),
    owner: owner.toBase58(),
    mint: entry.mint,
    pool: entry.pool,
    config: entry.config,
    configHash: entry.configHash,
    wire: Buffer.from(wire).toString('base64'),
    minimum: quote.minimumAmountOut,
    received: received.toString(),
    spent: spent.toString(),
    feeLamports: String(fee.value),
    debitLamports: String(solDebit),
    slot: sim.context.slot,
    receiveAccount: receive.toBase58(),
    ...block,
  });
}

export async function reviewPoolBuy(inscription, amount, owner, signal) {
  const entry = await getVerifiedLaunch(inscription, { signal });
  if (!getMainnetTemplateByConfig(entry.config, entry.configHash))
    fail('This launch configuration is inactive.');
  const review = await simulatePoolBuy(entry, amount, owner, signal);
  signable.add(review);
  return review;
}

export function validateSignedPoolSwap(transaction, message) {
  if (!Buffer.from(transaction.serializeMessage()).equals(message))
    fail('The wallet changed the reviewed trade.');
  if (!transaction.signature || !transaction.verifySignatures())
    fail('The wallet signature could not be verified.');
  return bs58.encode(transaction.signature);
}

export async function signAndSendPoolBuy(review, wallet, onSigned, store = localStorage) {
  if (!signable.delete(review)) fail('Simulate a fresh registered trade before signing.');
  if (
    !getMainnetTemplateByConfig(review.config, review.configHash) ||
    wallet.publicKey?.toBase58() !== review.owner
  )
    fail('The connected wallet or pool configuration changed. Review again.');
  const conn = await mainnetConnection();
  if ((await conn.getBlockHeight('confirmed')) >= review.lastValidBlockHeight)
    fail('This review expired. Request a fresh trade.');
  const tx = Transaction.from(Buffer.from(review.wire, 'base64'));
  const message = Buffer.from(tx.serializeMessage());
  const signed = await wallet.signTransaction(tx);
  const signature = validateSignedPoolSwap(signed, message);
  const receipt = {
    signature,
    pool: review.pool,
    mint: review.mint,
    owner: review.owner,
    amountIn: review.spent,
    minimumOut: review.minimum,
    blockhash: review.blockhash,
    lastValidBlockHeight: review.lastValidBlockHeight,
  };
  store.setItem(receiptPrefix + review.mint, JSON.stringify(receipt));
  onSigned(receipt);
  const returned = await conn.sendRawTransaction(signed.serialize(), {
    skipPreflight: false,
    preflightCommitment: 'confirmed',
    maxRetries: 2,
  });
  if (returned !== signature) fail('RPC returned a different signature. Check the saved trade receipt.');
  return receipt;
}

export function lastPoolBuy(mint, store = localStorage) {
  try {
    const receipt = JSON.parse(store.getItem(receiptPrefix + mint));
    if (
      receipt?.mint === mint &&
      typeof receipt.signature === 'string' &&
      bs58.decode(receipt.signature).length === 64
    )
      return receipt;
  } catch {
    /* The browser may disable local receipts. */
  }
  return null;
}

export async function poolBuyStatus(receipt, signal) {
  const conn = await mainnetConnection(MAINNET.rpc, signal);
  const { value } = await conn.getSignatureStatuses([receipt.signature], { searchTransactionHistory: true });
  if (value[0]?.err) return 'Failed on Solana';
  if (value[0]) return 'Solana ' + (value[0].confirmationStatus || 'processed');
  if ((await conn.getBlockHeight('finalized')) > receipt.lastValidBlockHeight)
    return 'Blockhash expired. This RPC has no transaction record.';
  return 'Awaiting Solana confirmation';
}
