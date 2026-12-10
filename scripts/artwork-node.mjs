import { spawn, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import {
  markerFile,
  nodeDirectory,
  nodeReady,
  rpc,
  rpcOrigin,
  selectedNode,
} from '../server/artwork-node.mjs';

const repo = nodeDirectory + 'repo';
const binary = nodeDirectory + 'bin/ipfs';
const env = { ...process.env, IPFS_PATH: repo };
const run = (...args) => execFileSync(binary, args, { env, encoding: 'utf8' }).trim();
const marker = await selectedNode();
const ready = await nodeReady(marker);
async function freePorts() {
  const listeners = [];
  try {
    const ports = [];
    for (let i = 0; i < 3; i++) {
      const socket = net.createServer();
      await new Promise((resolve, reject) => socket.once('error', reject).listen(0, '127.0.0.1', resolve));
      listeners.push(socket);
      ports.push(socket.address().port);
    }
    return ports;
  } finally {
    await Promise.all(listeners.map((socket) => new Promise((resolve) => socket.close(resolve))));
  }
}
async function start() {
  if (ready) return console.log('Project artwork node is already running at ' + rpcOrigin(marker));
  if (!existsSync(binary)) throw Error('Install the project binary with sh scripts/install-artwork-node.sh');
  await mkdir(repo, { recursive: true, mode: 0o700 });
  if (!existsSync(repo + '/config')) run('init', '--empty-repo', '--profile=lowpower');
  const peerId = run('config', 'Identity.PeerID');
  const activeApi = await readFile(repo + '/api', 'utf8').catch(() => '');
  const activePort = activeApi.trim().match(/^\/ip4\/127\.0\.0\.1\/tcp\/(\d+)$/)?.[1];
  if (activePort && (await nodeReady({ apiPort: Number(activePort), peerId })))
    throw Error(
      'The project repo already has a running daemon. Stop that daemon before selecting a new one.',
    );
  const [apiPort, gatewayPort, swarmPort] = await freePorts();
  const node = { apiPort, gatewayPort, peerId };
  const addr = (port) => '/ip4/127.0.0.1/tcp/' + port;
  const config = {
    'Addresses.API': addr(apiPort),
    'Addresses.Gateway': addr(gatewayPort),
    'Addresses.Swarm': [addr(swarmPort)],
    'Discovery.MDNS.Enabled': false,
    'Swarm.DisableNatPortMap': true,
    'Gateway.NoFetch': true,
    'Routing.Type': 'dhtclient',
    'Provide.Strategy': 'pinned',
    'Datastore.StorageMax': '256MB',
    'Datastore.GCPeriod': '15m',
  };
  for (const [key, value] of Object.entries(config)) run('config', '--json', key, JSON.stringify(value));
  const child = spawn(binary, ['daemon', '--enable-gc'], { env, stdio: 'inherit' });
  const completed = new Promise((resolve, reject) =>
    child.once('error', reject).once('exit', (code) => resolve(code ?? 1)),
  );
  const interrupt = () => child.kill('SIGTERM');
  process.once('SIGTERM', interrupt);
  process.once('SIGINT', interrupt);
  try {
    let started = false;
    for (let i = 0; i < 60 && child.exitCode === null; i++) {
      if (await nodeReady(node)) {
        started = true;
        break;
      }
      await delay(250);
    }
    if (!started) throw Error('Project artwork node did not start.');
    const tmp = markerFile + '.' + process.pid;
    await writeFile(tmp, JSON.stringify(node), { mode: 0o600 });
    await rename(tmp, markerFile);
    console.log('Selected project artwork node at ' + rpcOrigin(node));
    const code = await completed;
    if (code !== 0) throw Error('Kubo stopped with status ' + code);
  } finally {
    if (child.exitCode === null && child.signalCode === null) interrupt();
    if ((await selectedNode())?.apiPort === apiPort) await rm(markerFile, { force: true });
  }
}

try {
  switch (process.argv[2]) {
    case 'start':
      await start();
      break;
    case 'status': {
      if (!ready) {
        console.log('Project artwork node is offline.');
        break;
      }
      const result = await (await rpc(marker, 'swarm/peers')).json();
      console.log(
        'Artwork RPC ' +
          rpcOrigin(marker) +
          '\nGateway http://127.0.0.1:' +
          marker.gatewayPort +
          '\nConnected IPFS peers ' +
          (result.Peers?.length ?? 0),
      );
      break;
    }
    case 'stop':
      if (ready) {
        await rpc(marker, 'shutdown');
        console.log('Requested project artwork node shutdown.');
      } else console.log('Project artwork node is already offline.');
      break;
    default:
      throw Error('Use node scripts/artwork-node.mjs start, status or stop.');
  }
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
