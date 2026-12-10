import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, SystemProgram, Transaction } from '@solana/web3.js';
import { getWallets } from '@wallet-standard/app';

test('connected wallet sessions bind the reviewed account and network and support cancellation', async () => {
  globalThis.window = new EventTarget();
  const api = await import('../web/wallet-session.mjs');
  const signer = Keypair.generate();
  const address = signer.publicKey.toBase58();
  const account = {
    address,
    publicKey: signer.publicKey.toBytes(),
    chains: ['solana:mainnet'],
    features: ['solana:signTransaction'],
  };
  let changed,
    signedCount = 0;
  const wallet = {
    name: 'Test wallet',
    chains: ['solana:mainnet'],
    accounts: [account],
    features: {
      'standard:connect': { connect: async () => ({ accounts: [account] }) },
      'standard:events': {
        on: (_, fn) => {
          changed = fn;
          return () => {
            changed = null;
          };
        },
      },
      'solana:signTransaction': {
        supportedTransactionVersions: ['legacy'],
        signTransaction: async ({ transaction, chain }) => {
          assert.equal(chain, 'solana:mainnet');
          const tx = Transaction.from(transaction);
          tx.partialSign(signer);
          signedCount++;
          return [{ signedTransaction: tx.serialize() }];
        },
      },
    },
  };
  api.discoverWallets();
  const unregister = getWallets().register(wallet);
  try {
    const request = api.connectSolana();
    assert.equal(api.getWalletSnapshot().solana, null);
    await api.chooseWallet(api.walletOptions('solana')[0]);
    const conn = await request;
    assert.equal(conn.publicKey.toBase58(), address);
    const tx = new Transaction({
      feePayer: signer.publicKey,
      recentBlockhash: Keypair.generate().publicKey.toBase58(),
    });
    tx.add(
      SystemProgram.transfer({
        fromPubkey: signer.publicKey,
        toPubkey: Keypair.generate().publicKey,
        lamports: 1,
      }),
    );
    assert.equal((await conn.signTransaction(tx)).verifySignatures(), true);
    wallet.accounts = [];
    changed({ accounts: [] });
    assert.equal(api.getWalletSnapshot().solana, null);
    await assert.rejects(conn.signTransaction(tx), /changed/);
    assert.equal(signedCount, 1);
    let network = 'BITCOIN_TESTNET',
      payFrom = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa';
    const sent = [];
    window.unisat = {
      requestAccounts: async () => [payFrom],
      getAccounts: async () => [payFrom],
      getChain: async () => ({ enum: network }),
      sendBitcoin: async (target, sats) => {
        sent.push([target, sats]);
        return 'f'.repeat(64);
      },
    };
    const btc = api.connectBitcoin();
    await api.chooseWallet(api.walletOptions('bitcoin')[0]);
    assert.match(api.getWalletSnapshot().picker.error, /mainnet/);
    network = 'BITCOIN_MAINNET';
    await api.chooseWallet(api.walletOptions('bitcoin')[0]);
    const payment = await btc;
    await assert.rejects(payment.sendBitcoin('not-an-address', 1), /valid Bitcoin/);
    await payment.sendBitcoin(payFrom, 1234);
    assert.deepEqual(sent, [[payFrom, 1234]]);
    payFrom = '1BoatSLRHtKNngkdXEeobR76b53LETtpyT';
    await assert.rejects(payment.sendBitcoin(payFrom, 123), /changed/);
    await api.disconnectWallet('bitcoin');
    const canceled = api.connectSolana();
    api.closeWalletPicker();
    await assert.rejects(canceled, /closed/);
  } finally {
    unregister();
    delete globalThis.window;
  }
});
