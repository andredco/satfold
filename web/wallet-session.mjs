// Connection permissions and transaction approvals are separate wallet interactions.
// Keep signer objects in memory. UI subscribers only receive the connected public addresses.
import { getWallets } from '@wallet-standard/app';

const SOL = 'solana:mainnet';
const BTC = 'bip122:000000000019d6689c085ae165831e93';
const listeners = new Set();
const sessions = { solana: null, bitcoin: null };
let state = { solana: null, bitcoin: null, picker: null };
let pending = null;
let registry;
let metaMaskPresent = false;

function update(patch) {
  state = { ...state, ...patch };
  listeners.forEach((fn) => fn());
}
export const getWalletSnapshot = () => state;
export function subscribeWallet(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function discoverWallets() {
  if (registry || typeof window === 'undefined') return;
  registry = getWallets();
  registry.on('register', () => update({}));
  registry.on('unregister', (...removed) => {
    if (removed.includes(sessions.solana?.source)) forget('solana');
    update({});
  });
  window.addEventListener('eip6963:announceProvider', (event) => {
    if (event.detail?.info?.rdns === 'io.metamask' && !metaMaskPresent) {
      metaMaskPresent = true;
      update({});
    }
  });
  window.dispatchEvent(new Event('eip6963:requestProvider'));
}

export function walletOptions(chain) {
  discoverWallets();
  if (chain === 'solana') {
    const options = (registry?.get() || [])
      .filter(
        (w) =>
          w.chains.includes(SOL) && w.features['standard:connect'] && w.features['solana:signTransaction'],
      )
      .map((w) => ({ name: w.name, source: w, kind: 'standard' }));
    const legacy = window.phantom?.solana || window.solana;
    if (legacy?.connect && legacy?.signTransaction) {
      const name = legacy.isPhantom ? 'Phantom' : 'Browser Solana wallet';
      if (!options.some((option) => option.name === name))
        options.push({ name, source: legacy, kind: 'injected' });
    }
    return options;
  }
  const options = [];
  if (metaMaskPresent || window.ethereum?.isMetaMask) options.push({ name: 'MetaMask', kind: 'metamask' });
  if (window.unisat?.getChain && window.unisat?.requestAccounts)
    options.push({ name: 'UniSat', source: window.unisat, kind: 'unisat' });
  if (window.phantom?.bitcoin?.requestAccounts)
    options.push({ name: 'Phantom', source: window.phantom.bitcoin, kind: 'phantom' });
  return options;
}

function watch(provider, names, invalidate) {
  for (const name of names) provider.on?.(name, invalidate);
  return () => {
    for (const name of names) (provider.off || provider.removeListener)?.call(provider, name, invalidate);
  };
}

async function solanaSession({ name, source, kind }) {
  const { PublicKey, Transaction, VersionedTransaction } = await import('@solana/web3.js');
  const standard = kind === 'standard';
  const feature = source.features?.['solana:signTransaction'];
  const account = standard
    ? (await source.features['standard:connect'].connect()).accounts.find(
        (a) => a.chains.includes(SOL) && a.features.includes('solana:signTransaction'),
      )
    : (await source.connect())?.publicKey || source.publicKey;
  if (!account) throw Error('Select a Solana mainnet account with transaction signing enabled.');
  const key = new PublicKey(standard ? account.publicKey : account.toBase58());
  const address = key.toBase58();
  function current() {
    if (sessions.solana !== session) return false;
    return standard
      ? source.accounts.some((a) => a.address === address && a.chains.includes(SOL))
      : source.publicKey?.toBase58() === address;
  }
  const signer = {
    name,
    address,
    get publicKey() {
      return current() ? key : null;
    },
    async signTransaction(tx) {
      if (!current()) throw Error('The Solana account changed. Reconnect and review again.');
      let signed;
      if (standard) {
        const legacy = typeof tx.serializeMessage === 'function';
        const version = legacy ? 'legacy' : tx.version;
        if (feature.supportedTransactionVersions && !feature.supportedTransactionVersions.includes(version))
          throw Error('This wallet does not support the Solana transaction format for this route.');
        const bytes = legacy
          ? tx.serialize({ requireAllSignatures: false, verifySignatures: false })
          : tx.serialize();
        const [output] = await feature.signTransaction({ account, chain: SOL, transaction: bytes });
        signed = legacy
          ? Transaction.from(output.signedTransaction)
          : VersionedTransaction.deserialize(output.signedTransaction);
      } else signed = await source.signTransaction(tx);
      if (!current()) throw Error('The Solana account changed during signing. Review again.');
      return signed;
    },
  };
  const session = { name, address, signer, source };
  session.watch = () =>
    standard
      ? source.features['standard:events']?.on('change', () => {
          if (!current()) forget('solana');
        })
      : watch(source, ['accountChanged', 'disconnect'], () => forget('solana'));
  session.disconnect = () =>
    standard ? source.features['standard:disconnect']?.disconnect() : source.disconnect?.();
  return session;
}

async function btcAddress(value) {
  const { address, networks } = await import('bitcoinjs-lib');
  try {
    address.toOutputScript(value, networks.bitcoin);
  } catch {
    throw Error('Select a valid Bitcoin mainnet address in your wallet.');
  }
  return value;
}

async function bitcoinSession({ name, source, kind }) {
  let address, client, transport, grantedMethods;
  if (kind === 'metamask') {
    const { getMultichainClient, getDefaultTransport } = await import('@metamask/multichain-api-client');
    transport = getDefaultTransport();
    try {
      await transport.connect();
      client = getMultichainClient({ transport });
      const result = await client.createSession({
        optionalScopes: { [BTC]: { methods: ['signPsbt'], notifications: [] } },
      });
      const id = result?.sessionScopes?.[BTC]?.accounts?.find((a) => a.startsWith(BTC + ':'));
      if (!id)
        throw Error(
          'MetaMask did not share a Bitcoin mainnet account. Enable Bitcoin in your wallet or choose UniSat.',
        );
      address = await btcAddress(id.slice(BTC.length + 1));
      grantedMethods = result.sessionScopes[BTC].methods;
    } catch (error) {
      await transport.disconnect().catch(() => {});
      throw error;
    }
  } else if (kind === 'unisat') {
    const accounts = await source.requestAccounts();
    if ((await source.getChain()).enum !== 'BITCOIN_MAINNET')
      throw Error('Switch UniSat to Bitcoin mainnet and reconnect.');
    address = await btcAddress(accounts[0]);
  } else {
    const accounts = await source.requestAccounts();
    address = await btcAddress(accounts.find((a) => a.purpose === 'payment')?.address);
  }
  const signer = { name, address };
  const session = { name, address, signer, source };
  if (client) {
    session.watch = () =>
      client.onNotification((notice) => {
        if (notice?.method === 'wallet_sessionChanged' || notice?.method === 'wallet_notify')
          forget('bitcoin');
      });
    session.close = () => transport.disconnect().catch(() => {});
  } else {
    session.watch = () =>
      watch(
        source,
        ['accountsChanged', 'accountChanged', 'networkChanged', 'chainChanged', 'disconnect'],
        () => forget('bitcoin'),
      );
  }
  if (client && grantedMethods?.includes('signPsbt')) {
    signer.signPsbt = async (psbt) => {
      const info = await client.getSession();
      if (
        sessions.bitcoin !== session ||
        !info?.sessionScopes?.[BTC]?.accounts?.includes(BTC + ':' + address)
      )
        throw Error('Reconnect the Bitcoin account that reviewed this order.');
      const result = await client.invokeMethod({
        scope: BTC,
        request: {
          method: 'signPsbt',
          params: { account: { address }, psbt, options: { fill: false, broadcast: false } },
        },
      });
      if (sessions.bitcoin !== session || result?.txid || typeof result?.psbt !== 'string')
        throw Error(
          'The wallet did not return a partially signed Bitcoin order. Inspect your wallet before retrying.',
        );
      return result.psbt;
    };
  }
  if (kind === 'unisat' && source.signPsbt)
    signer.signPsbt = async (base64, indexes) => {
      const [accounts, chain] = await Promise.all([source.getAccounts(), source.getChain()]);
      if (sessions.bitcoin !== session || accounts[0] !== address || chain.enum !== 'BITCOIN_MAINNET')
        throw Error('The Bitcoin account changed. Reconnect and review again.');
      const { Psbt } = await import('bitcoinjs-lib');
      const hex = await source.signPsbt(Psbt.fromBase64(base64).toHex(), {
        autoFinalized: false,
        toSignInputs: indexes.map((index) => ({ index, address })),
      });
      if (sessions.bitcoin !== session) throw Error('The Bitcoin account changed while signing.');
      return Psbt.fromHex(hex).toBase64();
    };
  if (kind === 'unisat' && source.sendBitcoin)
    signer.sendBitcoin = async (target, sats) => {
      await btcAddress(target);
      if (!Number.isSafeInteger(sats) || sats <= 0) throw Error('Invalid Bitcoin payment amount.');
      const [accounts, chain] = await Promise.all([source.getAccounts(), source.getChain()]);
      if (sessions.bitcoin !== session || accounts[0] !== address || chain.enum !== 'BITCOIN_MAINNET')
        throw Error('The Bitcoin account changed. Reconnect and review again.');
      const id = await source.sendBitcoin(target, sats);
      if (typeof id !== 'string' || !/^[0-9a-f]{64}$/i.test(id))
        throw Error('Check the Bitcoin wallet history for the submitted payment before retrying.');
      return id;
    };
  return session;
}

function forget(chain) {
  const session = sessions[chain];
  if (!session) return;
  sessions[chain] = null;
  session.off?.();
  session.close?.();
  update({ [chain]: null });
}
export async function disconnectWallet(chain) {
  const session = sessions[chain];
  forget(chain);
  await session?.disconnect?.();
}
export function closeWalletPicker() {
  const request = pending;
  pending = null;
  update({ picker: null });
  request?.reject(Error('Wallet selection closed.'));
}
export function openWalletPicker(chain = 'solana') {
  if (pending) return;
  update({ picker: { chain, busy: false, error: null } });
}
function connect(chain) {
  if (sessions[chain]) return Promise.resolve(sessions[chain].signer);
  if (pending && pending.chain === chain) return pending.promise;
  if (pending) return Promise.reject(Error('Finish the open wallet connection first.'));
  let finish, cancel;
  const promise = new Promise((resolve, reject) => {
    finish = resolve;
    cancel = reject;
  });
  pending = { chain, promise, resolve: finish, reject: cancel };
  update({ picker: { chain, busy: false, error: null } });
  return promise;
}
export const connectSolana = () => connect('solana');
export const connectBitcoin = () => connect('bitcoin');
export function selectWalletChain(chain) {
  if (state.picker?.busy || pending || !['bitcoin', 'solana'].includes(chain)) return;
  openWalletPicker(chain);
}
export const isWalletRequest = () => Boolean(pending);

export async function chooseWallet(option) {
  const picker = state.picker;
  if (!picker || picker.busy) return;
  const { chain } = picker;
  const task = { ...picker, busy: true, error: null };
  update({ picker: task });
  try {
    const session = await (chain === 'solana' ? solanaSession(option) : bitcoinSession(option));
    if (state.picker !== task) {
      session.close?.();
      return;
    }
    forget(chain);
    sessions[chain] = session;
    session.off = session.watch?.();
    const request = pending;
    pending = null;
    update({ [chain]: { name: session.name, address: session.address }, picker: null });
    request?.resolve(session.signer);
  } catch (error) {
    if (state.picker === task)
      update({ picker: { chain, busy: false, error: error?.message || 'Wallet connection declined.' } });
  }
}
