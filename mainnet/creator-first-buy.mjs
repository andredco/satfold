// A creator's optional SOL funding is a separate, recoverable on-chain conversion.
const prefix = 'satfold:creator:first-buy:';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const validFundingId = (value) => typeof value === 'string' && uuid.test(value);
export function firstBuyUnits(value, decimals, symbol) {
  const text =
    value == null || value === '' ? '0' : typeof value === 'string' ? value.replace(/^\./, '0.') : value;
  if (
    typeof text !== 'string' ||
    !new RegExp('^(?:0|[1-9]\\d{0,19})(?:\\.\\d{1,' + decimals + '})?$').test(text)
  )
    throw Error('Enter the ' + symbol + ' first buy with up to ' + decimals + ' decimal places.');
  const [whole, frac = ''] = text.split('.');
  const units = BigInt(whole + frac.padEnd(decimals, '0'));
  if (units > 18446744073709551615n) throw Error('The first-buy amount exceeds the network limit.');
  return units;
}
export function formatFirstBuy(raw, decimals) {
  const text = BigInt(raw)
    .toString()
    .padStart(decimals + 1, '0');
  const fraction = text.slice(-decimals).replace(/0+$/, '');
  return text.slice(0, -decimals) + (fraction ? '.' + fraction : '');
}
export function fundingIntent(input, wallet, pin) {
  if (!validFundingId(input.fundingId)) throw Error('Save the launch draft before converting SOL.');
  const inputRaw = firstBuyUnits(input.firstBuySol, 9, 'SOL').toString();
  if (inputRaw === '0') throw Error('Enter a positive SOL first buy.');
  return {
    id: input.fundingId,
    owner: wallet,
    inputRaw,
    config: pin.config,
    configHash: pin.configHash,
    name: input.name,
    symbol: input.symbol,
    inventory: input.bitcoinInventory || null,
  };
}
export function loadFunding(intent, store = localStorage) {
  const raw = store.getItem(prefix + intent.id);
  if (!raw) return null;
  const record = JSON.parse(raw);
  if (
    (record.intent?.inventory ?? null) !== (intent.inventory ?? null) ||
    Object.keys(intent).some((key) => key !== 'inventory' && record.intent?.[key] !== intent[key])
  )
    throw Error(
      'This draft already has SOL funding for different token details, wallet, amount or fee preset. Use launch recovery to restore its original settings.',
    );
  if (
    !record.receipt?.signature ||
    record.receipt.kind !== 'conversion' ||
    record.receipt.direction !== 'buy' ||
    record.receipt.owner !== intent.owner ||
    record.receipt.inputRaw !== intent.inputRaw ||
    record.quotedOutRaw !== record.receipt.quotedOutRaw ||
    record.minimumOutRaw !== record.receipt.minimumOutRaw ||
    !/^[1-9]\d*$/.test(record.quotedOutRaw)
  )
    throw Error('The saved funding receipt is incomplete. Check your wallet activity before continuing.');
  return record;
}
export function persistFunding(
  intent,
  review,
  receipt,
  expectedSignature = null,
  store = localStorage,
  draft = null,
) {
  const previous = loadFunding(intent, store);
  if ((previous?.receipt.signature ?? null) !== expectedSignature)
    throw Error('Another wallet review already saved funding for this draft. Resume its receipt.');
  if (
    review.owner !== intent.owner ||
    review.inputRaw !== intent.inputRaw ||
    !/^[1-9]\d*$/.test(review.quotedOutRaw) ||
    !receipt?.signature
  )
    throw Error('The signed conversion differs from the reviewed creator funding.');
  const resume = draft
    ? {
        fundingId: intent.id,
        inventoryEnabled: draft.inventoryEnabled === true,
        firstBuySol: formatFirstBuy(intent.inputRaw, 9),
        firstBuyWbtc: '',
        name: intent.name,
        symbol: intent.symbol,
        website: draft.website || '',
        description: draft.description || '',
        feeBps: draft.feeBps,
        metadataUri: draft.metadataUri || '',
      }
    : null;
  const record = {
    intent,
    quotedOutRaw: review.quotedOutRaw,
    minimumOutRaw: review.minimumOutRaw,
    receipt,
    draft: resume,
  };
  const key = prefix + intent.id,
    bytes = JSON.stringify(record);
  store.setItem(key, bytes);
  if (store.getItem(key) !== bytes) throw Error('The funding receipt could not be saved before submission.');
  return record;
}
export function fundingForLaunch(record, status) {
  if (status?.status !== 'finalized')
    throw Error('Wait for the WBTC conversion to finalize before launching.');
  if (
    !/^[1-9]\d*$/.test(status.receivedRaw) ||
    !/^[1-9]\d*$/.test(record.minimumOutRaw) ||
    BigInt(status.receivedRaw) < BigInt(record.minimumOutRaw)
  )
    throw Error('The finalized WBTC receipt does not satisfy the reviewed minimum.');
  // Positive slippage stays with the creator above the maximum DBC input they reviewed.
  const received = BigInt(status.receivedRaw),
    cap = BigInt(record.quotedOutRaw);
  const used = received < cap ? received : cap;
  return {
    fundingId: record.intent.id,
    owner: record.intent.owner,
    inputLamports: record.intent.inputRaw,
    conversionSignature: record.receipt.signature,
    receivedRaw: received.toString(),
    spendRaw: used.toString(),
    firstBuyWbtc: formatFirstBuy(used, 8),
    conversionSlot: status.slot,
  };
}
export async function lockFunding(id, task, locks = globalThis.navigator?.locks) {
  if (!validFundingId(id) || !locks?.request)
    throw Error('Open Satfold in a browser that supports secure wallet coordination.');
  return locks.request(prefix + id, { ifAvailable: true }, (lock) => {
    if (!lock) throw Error('This draft has an open wallet review in another tab.');
    return task();
  });
}

export function findFunding(store = localStorage) {
  const rows = [];
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (!key?.startsWith(prefix)) continue;
    try {
      const raw = JSON.parse(store.getItem(key));
      if (
        validFundingId(raw.intent?.id) &&
        key === prefix + raw.intent.id &&
        raw.draft &&
        loadFunding(raw.intent, store)
      )
        rows.push(raw);
    } catch {
      /* Damaged receipts never authorize a spend. */
    }
  }
  return rows;
}
