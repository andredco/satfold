import { MAINNET_TEMPLATE, getMainnetTemplates } from '../mainnet/template.mjs';

const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
const localHost = (name) =>
  loopback.has(name) || name.startsWith('127.') || name.endsWith('.localhost') || name === 'localhost.';
const localPeer = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
export const serviceError = (status, message) => Object.assign(Error(message), { status });

export function publicOrigin(text) {
  if (!text) return null;
  const url = new URL(text);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.hash ||
    url.search ||
    !/^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])$/i.test(url.hostname) ||
    localHost(url.hostname) ||
    ![url.origin, url.origin + '/'].includes(text)
  ) {
    throw Error(
      'SATFOLD_PUBLIC_ORIGIN must be one canonical public HTTPS origin without a path, credentials or wildcard.',
    );
  }
  return url.origin;
}

export function releaseService(origin, readPins = () => (MAINNET_TEMPLATE ? getMainnetTemplates() : [])) {
  const expected = publicOrigin(origin);
  if (!expected) throw Error('Set SATFOLD_PUBLIC_ORIGIN before starting the shared service.');
  return {
    origin: expected,
    pins() {
      const pins = readPins().filter((pin) => Number.isInteger(pin.feeBps));
      if (!pins.length)
        throw serviceError(503, 'Shared mainnet service awaits a published fee-tier configuration.');
      return pins;
    },
  };
}

export function sharedRequest(req, service) {
  const denied = () => serviceError(403, 'Use the configured launchpad origin.');
  if (!localPeer.has(req.socket.remoteAddress) || !req.url?.startsWith('/') || req.url.startsWith('//'))
    throw denied();
  for (const header of ['host', 'origin', 'x-forwarded-proto']) {
    if ((req.headersDistinct?.[header]?.length ?? 0) > 1) throw denied();
  }
  const raw = req.headers.host;
  if (typeof raw !== 'string' || !/^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::[0-9]{1,5})?$/i.test(raw))
    throw denied();
  const origin = service?.origin || new URL('http://' + raw).origin;
  const url = new URL(req.url, origin);
  if (
    url.origin !== origin ||
    (req.headers.origin && req.headers.origin !== origin) ||
    (req.method === 'POST' && req.headers.origin !== origin)
  )
    throw denied();
  if (service) {
    if (new URL('https://' + raw).origin !== origin || req.headers['x-forwarded-proto'] !== 'https')
      throw denied();
    return { url, pins: service.pins() };
  }
  if (
    !loopback.has(url.hostname) ||
    req.headers.forwarded ||
    req.headers['x-forwarded-host'] ||
    req.headers['x-forwarded-proto']
  )
    throw denied();
  return { url, pins: null };
}

export function requireSharedPin(pins, config, hash) {
  if (pins && !pins.some((pin) => pin.config === config && pin.configHash === hash)) {
    throw serviceError(403, 'Configuration is outside the published fee-tier catalog.');
  }
}
