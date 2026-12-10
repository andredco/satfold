import { findFunding } from '../mainnet/creator-first-buy.mjs';

const signatureUrl = (signature) => 'https://explorer.solana.com/tx/' + encodeURIComponent(signature);
const html = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const core = () => import('./issuer-mainnet.mjs');
const prefix = 'kilnmark:dbc-mainnet:signed:';
const panelMounts = new WeakMap();
function units(value, decimals) {
  if (String(value).startsWith('-')) return '-' + units(String(value).slice(1), decimals);
  const s = String(value).padStart(decimals + 1, '0');
  if (!decimals) return s;
  const fraction = s.slice(-decimals).replace(/0+$/, '');
  return s.slice(0, -decimals) + (fraction ? '.' + fraction : '');
}
function details(pairs) {
  return (
    '<dl class="mn-details">' +
    pairs
      .map(([key, value]) => '<div><dt>' + html(key) + '</dt><dd>' + html(value) + '</dd></div>')
      .join('') +
    '</dl>'
  );
}
function download(name, body, type) {
  const url = URL.createObjectURL(new Blob([body], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function mount(container) {
  panelMounts.get(container)?.();
  const listeners = new AbortController();
  let releaseBitcoin;
  const dispose = () => {
    listeners.abort();
    releaseBitcoin?.();
  };
  panelMounts.set(container, dispose);
  const live = () => !listeners.signal.aborted && container.isConnected;
  function action(selector, fn) {
    const button = container.querySelector(selector);
    if (!button) return;
    button.onclick = async () => {
      if (button.disabled) return;
      button.disabled = true;
      try {
        await fn();
      } catch (err) {
        if (live()) container.querySelector('[data-issue-message]').textContent = err.message || String(err);
      } finally {
        if (button.isConnected) button.disabled = false;
      }
    };
  }
  return {
    dispose,
    signal: listeners.signal,
    live,
    action,
    setRelease: (fn) => {
      releaseBitcoin?.();
      releaseBitcoin = fn;
    },
  };
}
export function hasMainnetLaunchReceipt() {
  try {
    if (findFunding().length) return true;
    for (let i = 0; i < localStorage.length; i++) if (localStorage.key(i)?.startsWith(prefix)) return true;
  } catch {
    /* Browser state may be disabled. */
  }
  return false;
}
async function paintReceipt(
  container,
  view,
  receipt,
  result = {
    state: 'saved',
    detail: 'The wallet signed this transaction. Inspect finality or submit these exact signed bytes.',
  },
) {
  if (!view.live()) return;
  const api = await core();
  if (!view.live()) return;
  const closed = ['failed', 'expired', 'finalized'].includes(result.state);
  const m = receipt.manifest;
  container.innerHTML = `<h3>${result.state === 'finalized' ? 'Solana issuance finalized' : 'Solana launch receipt'}</h3>
    ${details([
      ['Asset', m.name + ' · ' + m.symbol],
      ['Creator', m.creator],
      ['Mint', m.mint],
      ['Pool', m.pool],
      ['Solana signature', receipt.signature],
      ['Status', result.state],
      ...(receipt.firstBuyFunding ? [['SOL creator funding', units(receipt.firstBuyFunding.inputLamports,9)+' SOL'], ['WBTC received',units(receipt.firstBuyFunding.receivedRaw,8)+' WBTC']] : []),
      ...(receipt.authorization ? [['Launch authorization', 'ML-DSA-44 · manifest and signed Solana bytes'], ['Signed transaction SHA-256', receipt.authorization.solanaWireDigest]] : []),
      ...(result.slot ? [['Finalized slot', result.slot]] : []),
      ...(result.walletDeltas
        ? [
            ['Finalized wallet WBTC change', units(result.walletDeltas.wbtc, 8) + ' WBTC'],
            ['Finalized wallet token change', units(result.walletDeltas.base, m.decimals) + ' ' + m.symbol],
            ['Finalized network fee', units(result.walletDeltas.feeLamports, 9) + ' SOL'],
          ]
        : []),
    ])}
    <p>${html(result.detail || 'The signed DBC initialization and its chain commitment match the manifest.')}</p>
    <div class="mn-actions"><a class="mn-link" target="_blank" rel="noopener" href="${signatureUrl(receipt.signature)}">Open Solana transaction</a>
    ${receipt.firstBuyFunding ? '<a class="mn-link" rel="noopener" target="_blank" href="'+signatureUrl(receipt.firstBuyFunding.conversionSignature)+'">View SOL conversion</a>' : ''}
    ${!closed ? '<button type="button" class="btn secondary" data-poll>Check finality</button>' : ''}
    ${result.state === 'unconfirmed' && api.canSubmitReceipt(receipt) ? '<button type="button" class="btn primary" data-send>Submit this signed transaction</button>' : ''}
    <button type="button" class="mn-link" data-save-receipt>Download signed recovery file</button></div><p class="mn-feedback" role="status" data-issue-message></p>
    <section data-inscribe></section>`;
  view.action('[data-save-receipt]', () =>
    download('satfold-signed-launch.json', JSON.stringify(receipt, null, 2), 'application/json'),
  );
  view.action('[data-poll]', async () =>
    paintReceipt(container, view, receipt, await api.inspectReceipt(receipt)),
  );
  view.action('[data-send]', async () =>
    paintReceipt(container, view, receipt, await api.sendReceipt(receipt)),
  );
  if (result.state === 'finalized' && view.live()) {
    const { mountMainnetInscription } = await import('./mainnet-inscribe.mjs');
    if (view.live())
      view.setRelease(
        mountMainnetInscription(container.querySelector('[data-inscribe]'), {
          content: result.content,
          signature: receipt.signature,
        }),
      );
  }
}
export function mountMainnetRecovery(container) {
  const view = mount(container);
  (async () => {
    const api = await core();
    if (!view.live()) return;
    const rows = api.findReceipts();
    const funding = findFunding();
    container.innerHTML = `<h3>Resume a signed launch</h3>${rows.length ? '<label>Signed issue<select data-resume-choice>' + rows.map((r, i) => '<option value="' + i + '">' + html(r.manifest.name + ' · ' + r.signature.slice(0, 12) + '…') + '</option>').join('') + '</select></label><button type="button" class="btn secondary" data-resume>Read finalized status</button>' : '<p>This browser has no saved launch receipts.</p>'}
    <label>Import a signed launch receipt<input type="file" data-import accept="application/json,.json"></label>
    <button type="button" class="btn secondary" data-read>Inspect receipt</button><p role="status" data-issue-message></p>`;
    if(funding.length) {
      const section=document.createElement('section');
      section.innerHTML='<h3>Resume a SOL first buy</h3><label>Saved conversion<select data-funding-choice></select></label><button type="button" class="btn secondary" data-restore-funding>Restore funded draft</button>';
      const select=section.querySelector('select');
      funding.forEach((r,i)=>select.add(new Option(r.intent.name+' · '+units(r.intent.inputRaw,9)+' SOL · '+r.receipt.signature.slice(0,8)+'…',String(i))));
      container.append(section);
      view.action('[data-restore-funding]',()=>window.dispatchEvent(new CustomEvent('satfold:funded-draft',{detail:funding[Number(select.value)].draft})));
    }
    const show = async (r) => paintReceipt(container, view, r, await api.inspectReceipt(r));
    view.action('[data-resume]', () =>
      show(rows[Number(container.querySelector('[data-resume-choice]').value)]),
    );
    view.action('[data-read]', async () => {
      const f = container.querySelector('[data-import]').files[0];
      if (!f || f.size > 18000) throw Error('Select a signed Satfold JSON receipt under 18 KB.');
      await show(JSON.parse(await f.text()));
    });
  })().catch((e) => {
    if (view.live()) container.textContent = e.message;
  });
  return view.dispose;
}

export function mountMainnetIssuer(container, input, template) {
  const view = mount(container);
  if (!template?.config || !template?.configHash) {
    container.textContent = 'Mainnet signing requires a published Satfold template.';
    return view.dispose;
  }
  let wallet, keys, generated, draft;
  container.innerHTML = `<h3>Prepare your mainnet issue</h3><p>Connect the wallet that will pay for issuance and receive your optional first buy.</p>
    <button type="button" class="btn primary" data-connect>Connect issuing wallet</button>
    <p role="status" data-issue-message></p>`;
  async function backup() {
    const api = await core();
    generated = api.metadataForLaunch(input);
    if (!view.live()) return;
    container.innerHTML = `<h3>Save the Bitcoin ownership key</h3>
    <p>This unencrypted ownership key signs the Bitcoin genesis authorization after your Solana wallet signs. Save the key before reviewing your launch.</p>
    ${details([
      ['Issuing wallet', wallet.publicKey.toBase58()],
      ['Ownership-key fingerprint', keys.ownerFingerprint],
    ])}
    <button type="button" class="btn secondary" data-backup>Download private key</button>
    <label class="ack"><input type="checkbox" data-saved disabled> I saved the private key securely.</label>
    ${generated.uri === null ? '<p>Your website requires more metadata bytes than fit on-chain. Host this metadata JSON, then enter its public HTTPS URL.</p><button type="button" class="mn-link" data-meta>Download metadata JSON</button><label>Hosted token metadata URI<input type="url" data-uri></label>' : ''}
    ${(Number(input.firstBuySol) > 0 || Number(input.firstBuyWbtc) > 0) ? '<label>Maximum Meteora first-buy slippage (percent)<input data-slippage value="0.5" required inputmode="decimal"></label>' : ''}
    <div class="mn-actions"><button type="button" class="btn primary" data-review disabled>Simulate and review costs</button></div><p role="status" data-issue-message></p>`;
    const ack = container.querySelector('[data-saved]'),
      review = container.querySelector('[data-review]');
    view.action('[data-backup]', () => {
      download(input.symbol + '-mainnet-owner.pem', keys.ownerBackup, 'application/x-pem-file');
      ack.disabled = false;
    });
    ack.onchange = () => {
      review.disabled = !ack.checked;
    };
    view.action('[data-meta]', () =>
      download(input.symbol + '-metadata.json', generated.json, 'application/json'),
    );
    view.action('[data-review]', async () => {
      if (!ack.checked) throw Error('Save the Bitcoin ownership key before reviewing the issue.');
      const selected = container.querySelector('[data-slippage]')?.value || '0';
      if (!/^(0|[1-9]\d?)(\.\d{1,2})?$/.test(selected))
        throw Error('Use a percentage below 100 with at most two decimal places.');
      container.querySelector('[data-issue-message]').textContent =
        'Reading the pinned configuration and simulating the proposed transaction…';
      const slippageBps = Math.round(Number(selected) * 100);
      const meta = generated.uri ?? container.querySelector('[data-uri]').value.trim();
      if (generated.uri === null && !meta.startsWith('https://'))
        throw Error('Enter the HTTPS address of the hosted metadata.');
      const reviewInput = { ...input, metadataUri:meta, slippageBps };
      const finish = async (intent) => {
        draft = await api.reviewLaunch({ ...reviewInput, ...(intent && { fundingIntent:intent }) },wallet.publicKey.toBase58(),keys);
        if(view.live()) await confirm(slippageBps,meta);
      };
      if(Number(input.firstBuySol) > 0) {
        const { showCreatorFunding } = await import('./creator-first-buy.mjs');
        if(!view.live()) return;
        await showCreatorFunding({container,view,input:reviewInput,template,keys,wallet,api,details,link:signatureUrl,finish,
          resume:({receipt,state})=>paintReceipt(container,view,receipt,state)});
      } else await finish();
    });
  }
  async function confirm(slippageBps, meta) {
    const m = draft.manifest;
    const feePercent = (Number(draft.initialFeeNumerator) * 100) / Number(draft.feeDenominator);
    container.innerHTML = `<h3>Review and sign on Solana mainnet</h3>
    ${details([
      ['Token', m.name + ' · ' + m.symbol],
      ['Network', 'Solana mainnet'],
      ['Paying wallet', m.creator],
      ['Meteora pool', m.pool],
      ['Reviewed config', m.config],
      ['Token metadata', meta || 'Name and symbol only'],
      ['Global supply', units(m.cap, m.decimals)],
      ['Solana allocation', units(m.solanaAllocation, m.decimals)],
      ['Bitcoin allocation', units(String(BigInt(m.cap) - BigInt(m.solanaAllocation)), m.decimals)],
      ['Ownership-key fingerprint', keys.ownerFingerprint],
      ...(m.bitcoinInventory ? [['Bitcoin inventory output',m.bitcoinInventory],['Bitcoin controller',input.inventoryController],['Six-confirmation checkpoint',m.bitcoinInventoryCheckpoint]] : []),
      ...(draft.firstBuyFunding ? [['SOL funding · finalized',units(draft.firstBuyFunding.inputLamports,9)+' SOL'],['Actual WBTC received',units(draft.firstBuyFunding.receivedRaw,8)+' WBTC']] : []),
      ['First buy', units(draft.firstBuyWbtc, 8) + ' WBTC'],
      ['Estimated first-buy tokens', units(draft.firstBuyEstimate, m.decimals)],
      ['Minimum first-buy tokens', units(draft.minimumBaseOut, m.decimals)],
      ['First-buy slippage limit', slippageBps / 100 + '%'],
      ['Genesis authorization', 'ML-DSA-44 · Bitcoin allocation and exact Solana issuance'],
      ['Initial curve fee', feePercent + '%'],
      ['Creator share of net bonding-curve trading fees', draft.creatorTradingFeePercentage + '%'],
      ['Partner fee recipient', draft.feeClaimer],
      ['Leftover-token recipient', draft.leftoverReceiver],
      ['Pool creation fee', units(draft.poolCreationFeeLamports, 9) + ' SOL'],
      ['Network fee', units(draft.networkFeeLamports, 9) + ' SOL'],
      ['Estimated total SOL debit including rent', units(draft.simulatedCostLamports, 9) + ' SOL'],
      ['Simulation slot', draft.simulationSlot],
      ['Last valid block height', draft.lastValidBlockHeight],
    ])}
    ${draft.firstBuyFunding ? '<a class="mn-link" rel="noopener" target="_blank" href="'+signatureUrl(draft.firstBuyFunding.conversionSignature)+'">View finalized SOL conversion ↗</a>' : ''}
    <p>Your wallet approves the reviewed Solana transaction. Bitcoin inscription fees are paid separately.</p>
    <div class="mn-actions"><button type="button" class="btn primary" data-sign>Sign and submit on mainnet</button><button type="button" class="btn secondary" data-refresh>Refresh review</button><button type="button" class="mn-link" data-unsigned>Download unsigned transaction</button></div><p role="status" data-issue-message></p>`;
    view.action('[data-unsigned]', () =>
      download(
        m.symbol + '-unsigned-mainnet.json',
        JSON.stringify(
          {
            encoding: 'base64',
            transaction: draft.transactionBase64,
            manifest: m,
            simulationSlot: draft.simulationSlot,
            lastValidBlockHeight: draft.lastValidBlockHeight,
            firstBuyWbtc: draft.firstBuyWbtc,
            minimumBaseOut: draft.minimumBaseOut,
            slippageBps,
          },
          null,
          2,
        ),
        'application/json',
      ),
    );
    view.action('[data-refresh]', () => backup());
    view.action('[data-sign]', async () => {
      container.querySelector('[data-refresh]').disabled = true;
      container.querySelector('[data-issue-message]').textContent = 'Waiting for wallet approval…';
      const api = await core();
      let receipt;
      try {
        receipt = await api.signReviewed(draft, keys, wallet);
      } catch (err) {
        if (view.live()) container.querySelector('[data-refresh]').disabled = false;
        throw err;
      }
      keys = null;
      if (!view.live()) return;
      await paintReceipt(container, view, receipt);
      if (!view.live()) return;
      try {
        await paintReceipt(container, view, receipt, await api.sendReceipt(receipt));
      } catch (err) {
        if (view.live())
          container.querySelector('[data-issue-message]').textContent =
            'Your signed launch is saved. Check finality before retrying. ' + err.message;
      }
    });
  }
  view.action('[data-connect]', async () => {
    const { connectSolana } = await import('./wallet-session.mjs');
    wallet = await connectSolana();
    if (!view.live()) return;
    const api = await core();
    let reserved;
    if(input.inventoryEnabled) {
      if(!input.inventoryMint || !input.bitcoinInventory || !input.bitcoinInventoryCheckpoint) throw Error('Verify the Bitcoin inventory before reviewing this launch.');
      const { getInventorySigner }=await import('./inventory-mint.mjs');
      reserved=await getInventorySigner(input.fundingId,input.inventoryMint);
    }
    keys = api.makeLaunchKeys(reserved);
    await backup();
  });
  return view.dispose;
}
