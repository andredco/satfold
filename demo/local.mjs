import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const run = promisify(execFile);
export const state = resolve(process.env.KILNMARK_STATE_DIR || join(homedir(), '.kilnmark', 'local'));
export const bitcoinUrl = 'http://127.0.0.1:29392';
export const ordUrl = 'http://127.0.0.1:29393';
export const solanaUrl = 'http://127.0.0.1:29510';
export const ordBin = process.env.ORD || 'ord';
export const ordArgs = [
  '--regtest',
  '--data-dir',
  join(state, 'index'),
  '--bitcoin-data-dir',
  join(state, 'core'),
  '--bitcoin-rpc-url',
  bitcoinUrl,
];
export async function cli(command, args, timeout = 90000) {
  const { stdout } = await run(command, args, { timeout, maxBuffer: 16 * 1024 * 1024 });
  return stdout.trim();
}
export async function btc(...args) {
  return cli(process.env.BITCOIN_CLI || 'bitcoin-cli', [
    '-regtest',
    '-datadir=' + join(state, 'core'),
    '-rpcport=29392',
    ...args.map(String),
  ]);
}
export async function ordWallet(...args) {
  const out = await cli(ordBin, [...ordArgs, 'wallet', '--server-url', ordUrl, ...args]);
  return out ? JSON.parse(out) : null;
}
export async function mine(n) {
  const { addresses } = await ordWallet('receive');
  return JSON.parse(await btc('generatetoaddress', n, addresses[0]));
}
export async function waitFor(test, description, timeout = 90000) {
  const until = Date.now() + timeout;
  let cause;
  do {
    try {
      const value = await test();
      if (value) return value;
    } catch (error) {
      cause = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  } while (Date.now() < until);
  throw new Error('Timed out waiting for ' + description, { cause });
}
export async function rpc(method, params = []) {
  const response = await fetch(solanaUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(6000),
  });
  const data = await response.json();
  if (!response.ok || data.error) throw new Error(method + ' failed: ' + JSON.stringify(data.error));
  return data.result;
}
