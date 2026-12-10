import published from './release-template.mjs';
import { assertMainnetSupply } from './preset.mjs';
import { requireFeeBps } from './trading-fee.mjs';

const oldKey = 'kilnmark:mainnet:operator:active:1';
const prefix = 'kilnmark:mainnet:operator:active:fee:';
export function isLoopback(host = globalThis.location?.hostname) {
  return ['localhost', '127.0.0.1', '[::1]'].includes(host);
}
export const MAINNET_TEMPLATE = published;
function templateFrom(value) {
  assertMainnetSupply(value);
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value.config) || !/^[a-f0-9]{64}$/.test(value.configHash))
    throw Error('Invalid mainnet configuration pin.');
  const pin = Object.fromEntries(
    ['config', 'configHash', 'cap', 'solanaAllocation', 'decimals'].map((k) => [k, value[k]]),
  );
  if (value.feeBps != null) pin.feeBps = requireFeeBps(value.feeBps);
  return Object.freeze(pin);
}
export function getMainnetTemplates() {
  if (published) return (Array.isArray(published) ? published : [published]).map(templateFrom);
  if (!isLoopback()) return [];
  const result = new Map();
  try {
    const store = globalThis.localStorage;
    const read = (key) => {
      try {
        const pin = templateFrom(JSON.parse(store.getItem(key)));
        result.set(pin.config, pin);
      } catch {
        /* Invalid or absent records do not authorize launches. */
      }
    };
    read(oldKey);
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (key?.startsWith(prefix)) read(key);
    }
  } catch {
    /* The browser may disable persistent storage. */
  }
  return [...result.values()].sort(
    (a, b) => (a.feeBps ?? Infinity) - (b.feeBps ?? Infinity) || a.config.localeCompare(b.config),
  );
}
export function getMainnetTemplate() {
  return getMainnetTemplates()[0] ?? null;
}
export function getMainnetTemplateForFee(bps) {
  const feeBps = requireFeeBps(bps);
  return getMainnetTemplates().find((pin) => pin.feeBps === feeBps) ?? null;
}
export function getMainnetTemplateByConfig(config, digest) {
  return getMainnetTemplates().find((pin) => pin.config === config && pin.configHash === digest) ?? null;
}
export function getMainnetTemplateScope() {
  return published ? 'release' : getMainnetTemplate() ? 'localhost' : null;
}
export function saveLocalTemplate(pin, { historical = false } = {}) {
  if (!isLoopback()) throw Error('Operator activation requires localhost.');
  if (published) throw Error('A published configuration catalog already governs this release.');
  const template = templateFrom(pin);
  if (!historical || template.feeBps != null) requireFeeBps(template.feeBps);
  globalThis.localStorage.setItem(prefix + pin.config, JSON.stringify(template));
  globalThis.dispatchEvent?.(new Event('kilnmark:template'));
  return template;
}
