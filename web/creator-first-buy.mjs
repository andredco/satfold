import {
  fundingIntent,
  loadFunding,
  persistFunding,
  lockFunding,
  formatFirstBuy,
} from '../mainnet/creator-first-buy.mjs';
import { getMainnetTemplateByConfig } from '../mainnet/template.mjs';

// Restart from the same persisted conversion after a navigation, wallet dismissal, or RPC timeout.
export async function showCreatorFunding({
  container,
  view,
  input,
  template,
  keys,
  wallet,
  api,
  details,
  link,
  finish,
  resume,
}) {
  const { reviewSolConversion, signSolConversion, checkSolConversion, submitSolConversion } = await import(
    '../mainnet/sol-conversion.mjs'
  );
  const owner = wallet.publicKey.toBase58();
  const intent = fundingIntent(input, owner, template);
  const message = (text) => {
    if (view.live()) container.querySelector('[data-issue-message]').textContent = text;
  };
  const requireWallet = () => {
    if (wallet.publicKey?.toBase58() !== owner)
      throw Error('Reconnect the creator wallet that reviewed this funding.');
    if (getMainnetTemplateByConfig(template.config, template.configHash)?.feeBps !== input.feeBps)
      throw Error('The reviewed launch fee configuration is no longer active.');
  };
  async function showQuote(previousSignature = null) {
    requireWallet();
    message('Checking SOL conversion, launch rent and available curve capacity…');
    const review = await reviewSolConversion({
      direction: 'buy',
      owner,
      amountRaw: intent.inputRaw,
      signal: view.signal,
    });
    const estimate = await api.reviewFundingCapacity(input, owner, keys, review);
    if (!view.live()) return;
    container.innerHTML =
      '<h3>Fund your creator buy</h3><p>Approval 1 of 2 converts SOL to WBTC in your wallet. The second approval creates the token and buys it. If you stop after converting, the WBTC stays in your wallet.</p>' +
      details([
        ['SOL to convert', formatFirstBuy(intent.inputRaw, 9) + ' SOL'],
        ['Estimated conversion', formatFirstBuy(review.quotedOutRaw, 8) + ' WBTC'],
        ['Minimum conversion', formatFirstBuy(review.minimumOutRaw, 8) + ' WBTC'],
        [
          'Estimated SOL debit for conversion, including fees and rent',
          formatFirstBuy(review.solDebitLamports, 9) + ' SOL',
        ],
        ['Additional SOL reserved for launch', formatFirstBuy(estimate.launchReserve, 9) + ' SOL'],
        [
          'Minimum estimated creator tokens across both quotes',
          formatFirstBuy(estimate.minimumBaseOut, 6) + ' ' + input.symbol,
        ],
        ['Maximum WBTC used for the first buy', formatFirstBuy(estimate.capWbtc, 8) + ' WBTC'],
      ]) +
      '<p>Any WBTC received above the reviewed purchase amount stays in your wallet. You will review the final Meteora purchase before signing.</p><div class="mn-actions"><button class="btn primary" type="button" data-convert>Approve SOL conversion</button><button class="btn secondary" type="button" data-requote>Refresh quote</button></div><p role="status" data-issue-message></p>';
    view.action('[data-requote]', () => showQuote(previousSignature));
    view.action('[data-convert]', async () => {
      container.querySelector('[data-requote]').disabled = true;
      message('Waiting for wallet approval…');
      try {
        await lockFunding(intent.id, async () => {
          requireWallet();
          const previous = loadFunding(intent);
          if ((previous?.receipt.signature ?? null) !== previousSignature)
            throw Error('A funding receipt already exists for this draft. Resume its transaction.');
          if (
            previous &&
            !['expired', 'failed'].includes((await checkSolConversion(previous.receipt, view.signal)).status)
          )
            throw Error('The existing conversion is still active.');
          await signSolConversion(review, wallet, (receipt) =>
            persistFunding(intent, review, receipt, previousSignature, localStorage, input),
          );
        });
      } finally {
        const saved = loadFunding(intent);
        if (view.live() && saved) await showReceipt(saved, true);
        else if (view.live()) container.querySelector('[data-requote]').disabled = false;
      }
    });
  }
  async function showReceipt(record, poll = false) {
    if (!view.live()) return;
    container.innerHTML =
      '<h3>Creator funding receipt</h3>' +
      details([['SOL conversion', formatFirstBuy(record.intent.inputRaw, 9) + ' SOL']]) +
      '<div class="mn-actions"><a class="mn-link" rel="noopener" target="_blank" href="' +
      link(record.receipt.signature) +
      '">View conversion on Solana ↗</a>' +
      '<button class="btn secondary" type="button" data-check>Check confirmation</button></div><p role="status" data-issue-message>Checking finalized WBTC received…</p>';
    view.action('[data-check]', () => showReceipt(record, true));
    let result = await checkSolConversion(record.receipt, view.signal);
    for (let i = 0; poll && i < 12 && result.status === 'pending' && view.live(); i++) {
      message('Awaiting finalized Solana confirmation…');
      await new Promise((resolve) => setTimeout(resolve, 1400));
      if (!view.live()) return;
      result = await checkSolConversion(record.receipt, view.signal);
    }
    if (!view.live()) return;
    const actions = container.querySelector('.mn-actions');
    if (result.status === 'finalized') {
      const existing = await api.findOpenFundedLaunch(intent.id);
      if (existing) {
        if (view.live()) await resume(existing);
        return;
      }
      message(
        'Received ' + formatFirstBuy(result.receivedRaw, 8) + ' WBTC. Preparing your launch and creator buy…',
      );
      actions.insertAdjacentHTML(
        'beforeend',
        '<button type="button" class="btn primary" data-finish>Review funded launch</button>',
      );
      view.action('[data-finish]', () => finish(intent));
      await finish(intent);
    } else if (['expired', 'failed'].includes(result.status)) {
      message('The conversion ' + result.status + '. Review a fresh quote to try again.');
      actions.insertAdjacentHTML(
        'beforeend',
        '<button type="button" class="btn primary" data-new>Review new conversion</button>',
      );
      view.action('[data-new]', () => showQuote(record.receipt.signature));
    } else {
      message('This conversion is awaiting finality. A retry submits the same signed transaction.');
      actions.insertAdjacentHTML(
        'beforeend',
        '<button type="button" class="btn secondary" data-retry>Retry same transaction</button>',
      );
      view.action('[data-retry]', async () => {
        await submitSolConversion(record.receipt, view.signal);
        await showReceipt(record, true);
      });
    }
  }
  const saved = loadFunding(intent);
  if (saved) return showReceipt(saved);
  return showQuote();
}
