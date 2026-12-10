import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { address, initEccLib, networks, payments, Transaction } from 'bitcoinjs-lib';
import * as ecc from '@bitcoinerlab/secp256k1';
import { prepareSignet, restoreSignet, signSignetReveal, SIGNET_GENESIS } from '../client/signet.mjs';

initEccLib(ecc);

const fixture = JSON.parse(readFileSync(new URL('../public/evidence/replay.json', import.meta.url)));
const genesis = {
  ...fixture.events[0].event,
  bitcoinGenesis: SIGNET_GENESIS,
  solanaGenesis: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
};
const destination = payments.p2wpkh({ hash: Buffer.alloc(20, 1), network: networks.testnet }).address;

function fakeParent(checkpoint) {
  const parent = new Transaction();
  parent.addInput(Buffer.alloc(32, 2), 0);
  parent.addOutput(address.toOutputScript(checkpoint.commitAddress, networks.testnet), 10000n);
  return { parent, utxo: { txid: parent.getId(), vout: 0, value: 10000 } };
}

test('Signet recovery reproduces the same reveal intent, exact fee and recipient', () => {
  const checkpoint = prepareSignet(genesis, destination, 2);
  const { parent, utxo } = fakeParent(checkpoint);
  const recovered = restoreSignet(JSON.parse(JSON.stringify(checkpoint)));
  const receipt = signSignetReveal(recovered, utxo, parent.toHex());
  const revealed = Transaction.fromHex(receipt.rawHex);
  assert.equal(revealed.virtualSize() * 2, receipt.feeSats);
  assert.equal(receipt.txid, signSignetReveal(checkpoint, utxo, parent.toHex()).txid);
  assert.equal(revealed.outs[0].value, 10000n - BigInt(checkpoint.feeSats));
  assert.deepEqual(revealed.outs[0].script, address.toOutputScript(destination, networks.testnet));
  assert.throws(() => signSignetReveal(recovered, { ...utxo, value: 10001 }, parent.toHex()), /value/);
  assert.throws(() => restoreSignet({ ...checkpoint, feeRate: 3 }), /recovery file/);
  assert.throws(() => prepareSignet(genesis, destination, 11), /fee rate/);
  assert.throws(
    () => prepareSignet({ ...genesis, bitcoinGenesis: '0'.repeat(64) }, destination),
    /Signet/
  );
  assert.throws(
    () => prepareSignet(genesis, payments.p2wpkh({ hash: Buffer.alloc(20, 1) }).address),
    /Signet/
  );
});

async function rpcPort() {
  const server = createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const binaries = ['BITCOIND', 'BITCOIN_CLI', 'ORD'].every((key) => process.env[key]);
test(
  'Bitcoin Core validates and mines the exact browser reveal; ord recovers its genesis bytes',
  {
    skip: binaries
      ? false
      : 'Set BITCOIND, BITCOIN_CLI and ORD to run the isolated regtest integration.',
  },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'kilnmark-signet-test-'));
    const port = await rpcPort();
    const args = ['-regtest', '-datadir=' + root, '-rpcport=' + port];
    const cli = (...params) =>
      execFileSync(process.env.BITCOIN_CLI, [...args, ...params.map(String)], {
        encoding: 'utf8',
      }).trim();
    let running = false;
    try {
      execFileSync(process.env.BITCOIND, [
        ...args,
        '-daemonwait',
        '-listen=0',
        '-connect=0',
        '-discover=0',
        '-txindex=1','-fallbackfee=0.00002000',
      ]);
      running = true;
      cli('createwallet', 'signet-reveal-test');
      const miner = cli('getnewaddress');
      cli('generatetoaddress', 101, miner);
      const checkpoint = prepareSignet(genesis, destination);
      const scriptPubKey = address.toOutputScript(checkpoint.commitAddress, networks.testnet);
      // Signet and regtest use the same consensus script bytes; only the receive address prefix changes.
      const regtestCommit = address.fromOutputScript(scriptPubKey, networks.regtest);
      const funding = cli('sendtoaddress', regtestCommit, '0.00010000');
      const [included] = JSON.parse(cli('generatetoaddress', 1, miner));
      const fundingHex = cli('getrawtransaction', funding, 'false', included);
      const parent = Transaction.fromHex(fundingHex);
      const vout = parent.outs.findIndex((output) => Buffer.from(output.script).equals(scriptPubKey));
      const receipt = signSignetReveal(checkpoint, { txid: funding, vout, value: 10000 }, fundingHex);
      assert.equal(
        JSON.parse(cli('testmempoolaccept', JSON.stringify([receipt.rawHex])))[0].allowed,
        true
      );
      assert.equal(cli('sendrawtransaction', receipt.rawHex), receipt.txid);
      const [revealBlock] = JSON.parse(cli('generatetoaddress', 1, miner));
      const mined = cli('getrawtransaction', receipt.txid, 'false', revealBlock);
      assert.equal(mined, receipt.rawHex);
      const { inscriptions } = JSON.parse(
        execFileSync(process.env.ORD, ['decode', '--compact'], { input: Buffer.from(mined, 'hex') })
      );
      assert.equal(inscriptions.length, 1);
      assert.equal(inscriptions[0].content_type, 'application/json');
      assert.equal(Buffer.from(inscriptions[0].body, 'hex').toString(), JSON.stringify(genesis));
      console.log('Regtest reveal checked by Bitcoin Core and ord:', receipt.inscriptionId);
    } finally {
      if (running) {
        cli('stop');
        for (let i = 0; i < 100; i++) {
          try {
            process.kill(Number(readFileSync(join(root, 'regtest', 'bitcoind.pid'), 'utf8')), 0);
          } catch {
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      }
      rmSync(root, { recursive: true, force: true });
    }
  }
);
