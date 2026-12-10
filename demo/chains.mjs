import { spawn } from 'node:child_process';
import {
  mkdirSync,
  openSync,
  closeSync,
  writeFileSync,
  readFileSync,
  existsSync,
  unlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { btc, cli, mine, ordArgs, ordBin, ordUrl, ordWallet, rpc, state, waitFor } from './local.mjs';

const pidFile = join(state, 'services.json');
const cmd = process.argv[2];
if (!['start', 'stop'].includes(cmd)) throw new Error('Usage: node demo/chains.mjs start|stop');
mkdirSync(state, { recursive: true, mode: 0o700 });
const services = existsSync(pidFile) ? JSON.parse(readFileSync(pidFile, 'utf8')) : {};
function launch(key, binary, args) {
  const log = openSync(join(state, key + '.log'), 'a', 0o600);
  const child = spawn(binary, args, { stdio: ['ignore', log, log], detached: true });
  closeSync(log);
  child.on('error', (e) => console.error(key, e.message));
  if (!child.pid) throw new Error('Could not start ' + binary);
  child.unref();
  services[key] = child.pid;
  writeFileSync(pidFile, JSON.stringify(services), { mode: 0o600 });
}
async function running(check) {
  try {
    return Boolean(await check());
  } catch {
    return false;
  }
}
if (cmd === 'stop') {
  // Match our private data directory before signalling a pid left from an older session.
  for (const key of ['ord', 'solana']) {
    const pid = services[key];
    if (!pid) continue;
    const command = await cli('ps', ['-p', String(pid), '-o', 'command=']).catch(() => '');
    if (command.includes(state)) process.kill(pid, 'SIGTERM');
  }
  if (existsSync(join(state, 'core', 'regtest', '.cookie'))) await btc('stop').catch(() => {});
  if (existsSync(pidFile)) unlinkSync(pidFile);
} else {
  for (const sub of ['core', 'index', 'keys'])
    mkdirSync(join(state, sub), { recursive: true, mode: 0o700 });
  if (!(await running(() => btc('getblockhash', 0)))) {
    await cli(process.env.BITCOIND || 'bitcoind', [
      '-datadir=' + join(state, 'core'),
      '-regtest',
      '-txindex=1',
      '-listen=0',
      '-discover=0',
      '-connect=0',
      '-rpcport=29392',
      '-daemonwait',
    ]);
  }
  if (!(await running(async () => (await fetch(ordUrl + '/status')).ok))) {
    launch('ord', ordBin, [
      ...ordArgs,
      '--index-cache-size',
      '33554432',
      'server',
      '--address',
      '127.0.0.1',
      '--http-port',
      '29393',
      '--polling-interval',
      '500ms',
    ]);
  }
  if (!(await running(() => rpc('getHealth')))) {
    launch('solana', process.env.SOLANA_TEST_VALIDATOR || 'solana-test-validator', [
      '--ledger',
      join(state, 'ledger'),
      '--bind-address',
      '127.0.0.1',
      '--rpc-port',
      '29510',
      '--faucet-port',
      '29512',
      '--dynamic-port-range',
      '29520-29565',
      '--gossip-port',
      '29513',
      '--quiet',
    ]);
  }
  await waitFor(async () => (await fetch(ordUrl + '/status')).ok, 'Ordinals index');
  await waitFor(() => rpc('getHealth'), 'local Solana validator');
  const wallets = JSON.parse(await btc('listwalletdir')).wallets;
  if (!wallets.some((wallet) => wallet.name === 'ord')) await ordWallet('create');
  if (!JSON.parse(await btc('listwallets')).includes('ord')) await btc('loadwallet', 'ord');
  if ((await ordWallet('balance')).cardinal < 1000000) await mine(101);
  console.log('Kilnmark local chains ready at Bitcoin regtest :29392 and Solana :29510.');
}
