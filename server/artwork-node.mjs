import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export const nodeDirectory = fileURLToPath(new URL('../.kilnmark/artwork-kubo/', import.meta.url));
export const markerFile = nodeDirectory + 'selected.json';

export async function selectedNode(file = markerFile) {
  try {
    const { apiPort, gatewayPort, peerId } = JSON.parse(await readFile(file, 'utf8'));
    if (![apiPort, gatewayPort].every((port) => Number.isInteger(port) && port > 1023 && port <= 65535))
      return null;
    if (typeof peerId !== 'string' || !/^[A-Za-z0-9]{32,96}$/.test(peerId)) return null;
    return { apiPort, gatewayPort, peerId };
  } catch {
    return null;
  }
}
export function rpcOrigin(node) {
  return 'http://127.0.0.1:' + node.apiPort;
}
export async function rpc(node, operation, request = fetch) {
  const response = await request(rpcOrigin(node) + '/api/v0/' + operation, {
    method: 'POST',
    signal: AbortSignal.timeout(2200),
    redirect: 'error',
  });
  if (!response.ok) throw Error('Project artwork node did not answer.');
  return response;
}
export async function nodeReady(node, request = fetch) {
  if (!node) return false;
  try {
    const identity = await (await rpc(node, 'id', request)).json();
    return identity.ID === node.peerId;
  } catch {
    return false;
  }
}
