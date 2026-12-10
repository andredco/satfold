import { Buffer } from 'buffer';
import { createOwnerKey } from './crypto-browser.mjs';
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js';
import {
  AuthorityType,
  TOKEN_PROGRAM_ID,
  MINT_SIZE,
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountInstruction,
  createInitializeMint2Instruction,
  createMintToCheckedInstruction,
  createSetAuthorityInstruction,
} from '@solana/spl-token';
import bs58 from 'bs58';
import { genesisCommitment, MEMO, validateGenesisTransaction, validateShape } from '../protocol/index.mjs';

const devnet = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const signet = '00000008819873e925422c1ff0f99f7cc9bbb232af63a077a480a3633bee1ef6';
const checkpointKey = 'kilnmark:public-issue:v1';
const devnetRpc = () => new Connection('https://api.devnet.solana.com', 'confirmed');
export function loadPublicCheckpoint() {
  const saved = localStorage.getItem(checkpointKey);
  return saved ? JSON.parse(saved) : null;
}
async function validateNetwork(connection, expected) {
  if ((await connection.getGenesisHash()) !== expected)
    throw Error('The Solana RPC returned a different network.');
}

export function makeGenesisTransaction(draft, payer, mint, rent, blockhash) {
  const ata = getAssociatedTokenAddressSync(mint, payer);
  return new Transaction({ feePayer: payer, recentBlockhash: blockhash }).add(
    SystemProgram.createAccount({
      fromPubkey: payer,
      newAccountPubkey: mint,
      lamports: rent,
      space: MINT_SIZE,
      programId: TOKEN_PROGRAM_ID,
    }),
    createInitializeMint2Instruction(mint, draft.decimals, payer, null),
    createAssociatedTokenAccountInstruction(payer, ata, payer, mint),
    createMintToCheckedInstruction(mint, ata, payer, BigInt(draft.solanaAllocation), draft.decimals),
    createSetAuthorityInstruction(mint, payer, AuthorityType.MintTokens, null),
    new TransactionInstruction({
      programId: new PublicKey(MEMO),
      keys: [{ pubkey: payer, isSigner: true, isWritable: false }],
      data: Buffer.from('kilnmark/0.1 genesis ' + genesisCommitment(draft)),
    }),
  );
}

export async function resumePublicIssue() {
  const saved = loadPublicCheckpoint();
  if (!saved) throw Error('There is no signed issue in this browser.');
  const connection = devnetRpc();
  await validateNetwork(connection, devnet);
  const tx = await connection.getParsedTransaction(saved.signature, {
    commitment: 'finalized',
    maxSupportedTransactionVersion: 0,
  });
  if (tx) {
    validateGenesisTransaction(saved.genesis, JSON.parse(JSON.stringify(tx)));
    return { ...saved, finalized: true };
  }
  const status = (
    await connection.getSignatureStatuses([saved.signature], { searchTransactionHistory: true })
  ).value[0];
  if (status?.err) throw Error('Solana rejected the signed transaction. The issue was not created.');
  if (!status && (await connection.getBlockHeight('finalized')) > saved.lastValidBlockHeight)
    throw Error('The signed transaction expired before inclusion. Start a fresh issue.');
  if (!status)
    await connection.sendRawTransaction(Buffer.from(saved.wire, 'base64'), {
      skipPreflight: false,
      maxRetries: 3,
    });
  await connection.confirmTransaction(
    {
      signature: saved.signature,
      blockhash: saved.blockhash,
      lastValidBlockHeight: saved.lastValidBlockHeight,
    },
    'finalized',
  );
  const finalized = await connection.getParsedTransaction(saved.signature, {
    commitment: 'finalized',
    maxSupportedTransactionVersion: 0,
  });
  if (!finalized)
    throw Error('The RPC has not returned the finalized launch yet. Resume this issue shortly.');
  validateGenesisTransaction(saved.genesis, JSON.parse(JSON.stringify(finalized)));
  return { ...saved, finalized: true };
}

export async function preparePublicIssue(input) {
  const { name, symbol, totalSupply, bitcoinAllocation } = input;
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 40 ||
    Buffer.byteLength(name) > 64 ||
    /[\0-\x1f\x7f]/.test(name) ||
    !/^[A-Z][A-Z0-9]{0,9}$/.test(symbol)
  )
    throw Error('Use a name of up to 40 characters and an uppercase ticker of up to 10 letters or digits.');
  for (const x of [totalSupply, bitcoinAllocation])
    if (
      typeof x !== 'string' ||
      !/^(0|[1-9]\d{0,15})$/.test(x) ||
      BigInt(x) > BigInt(Number.MAX_SAFE_INTEGER)
    )
      throw Error('Supply must be whole units within the supported range.');
  if (BigInt(totalSupply) <= BigInt(bitcoinAllocation))
    throw Error('Leave a positive allocation for Solana.');
  const { owner, ownerBackup, ownerFingerprint } = createOwnerKey();
  const mint = Keypair.generate();
  const fields = {
    protocol: 'kilnmark/0.1',
    op: 'genesis',
    bitcoinGenesis: signet,
    solanaGenesis: devnet,
    mint: mint.publicKey.toBase58(),
    name: name.trim(),
    symbol,
    decimals: 0,
    cap: totalSupply,
    solanaAllocation: String(BigInt(totalSupply) - BigInt(bitcoinAllocation)),
    owner,
  };
  return {
    mint: fields.mint,
    ownerFingerprint,
    ownerBackup,
    async publish(wallet) {
      if (!wallet?.connect || !wallet?.signTransaction)
        throw Error('Connect a wallet that supports Solana devnet and transaction signing.');
      const connection = devnetRpc();
      if (loadPublicCheckpoint()?.genesis?.mint === fields.mint) return resumePublicIssue();
      await validateNetwork(connection, devnet);
      const { publicKey } = await wallet.connect();
      const payer = new PublicKey(publicKey.toBytes());
      const [rent, block] = await Promise.all([
        connection.getMinimumBalanceForRentExemption(MINT_SIZE),
        connection.getLatestBlockhash('finalized'),
      ]);
      const tx = makeGenesisTransaction(fields, payer, mint.publicKey, rent, block.blockhash);
      const outgoing = tx.serializeMessage();
      tx.partialSign(mint);
      const signed = await wallet.signTransaction(tx);
      if (!Buffer.from(signed.serializeMessage()).equals(outgoing) || !signed.verifySignatures())
        throw Error('The signed transaction differs from the proposed issue.');
      const signature = bs58.encode(signed.signature),
        genesis = { ...fields, launchTx: signature };
      // Save only public data, before broadcasting. A page reload can resume the exact signed request.
      localStorage.setItem(
        checkpointKey,
        JSON.stringify({
          mint: fields.mint,
          signature,
          genesis,
          blockhash: block.blockhash,
          lastValidBlockHeight: block.lastValidBlockHeight,
          wire: Buffer.from(signed.serialize()).toString('base64'),
          explorer: 'https://explorer.solana.com/tx/' + signature + '?cluster=devnet',
        }),
      );
      return resumePublicIssue();
    },
  };
}

export async function verifyPublicGenesis(genesis) {
  validateShape(genesis);
  if (
    genesis?.protocol !== 'kilnmark/0.1' ||
    genesis.op !== 'genesis' ||
    genesis.solanaGenesis !== devnet ||
    genesis.bitcoinGenesis !== signet
  )
    throw Error('This issue must target Solana devnet and Bitcoin Signet.');
  const connection = devnetRpc();
  await validateNetwork(connection, devnet);
  const tx = await connection.getParsedTransaction(genesis.launchTx, {
    commitment: 'finalized',
    maxSupportedTransactionVersion: 0,
  });
  if (!tx) throw Error('The Solana genesis transaction has not reached finality.');
  validateGenesisTransaction(genesis, JSON.parse(JSON.stringify(tx)));
  return true;
}
