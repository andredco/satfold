// The browser prepares the exact genesis file. The creator's ord wallet selects
// the UTXOs, shows the transaction plan, signs, and publishes on their machine.
const validId = /^[0-9a-f]{64}i0$/;
const encoder = new TextEncoder();

function feeRate(value) {
  const number = Number(value);
  return /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value) && Number.isFinite(number) && number > 0 ? value : null;
}

function sameBytes(left, right) {
  return right instanceof Uint8Array && left.length === right.length &&
    left.every((byte, i) => byte === right[i]);
}

export function mountMainnetInscription(container, { content, signature, verifyHref, onInscription } = {}) {
  const abort = new AbortController();
  const { signal } = abort;
  container.innerHTML = '<p role="status">Checking the launch file…</p>';

  async function render() {
    const bytes = typeof content === 'string' ? encoder.encode(content) :
      (content instanceof Uint8Array ? Uint8Array.from(content) : null);
    if (!bytes || !signature) throw Error('A canonical launch file and its finalized Solana signature are required.');
    const { decodeLaunchInscription } = await import('./profile-mainnet.mjs');
    const launch = decodeLaunchInscription(bytes);
    if (launch.signature !== signature) throw Error('The launch file does not name the selected Solana transaction.');
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
      byte => byte.toString(16).padStart(2, '0')).join('');
    if (signal.aborted) return;
    const filename = 'satfold-' + digest.slice(0, 12) + '.json';
    container.innerHTML = `<section class="mn-inscription" aria-label="Publish the Bitcoin genesis inscription">
      <h3>Inscribe the launch on Bitcoin</h3>
      <p>Use a funded mainnet ord wallet. Run the preparation command in your wallet folder to write the exact launch bytes, then preview the fees.</p>
      <details><summary>Prepare the registration in your wallet folder</summary>
      <pre class="mn-hash"><code data-prepare></code></pre><button type="button" class="btn secondary" data-copy="prepare">Copy preparation command</button></details><div class="mn-actions">
      <a class="text-link" href="https://docs.ordinals.com/guides/wallet.html" target="_blank" rel="noopener">Set up an ord wallet</a></div>
      <dl class="mn-details"><div><dt>File</dt><dd data-name></dd></div><div><dt>SHA-256</dt><dd data-sha></dd></div>
      <div><dt>Inscription type</dt><dd>application/json</dd></div></dl>
      <label>Miner fee rate (sat/vB)<input data-fee type="text" inputmode="decimal" maxlength="20" autocomplete="off" placeholder="Enter your fee rate"></label>
      <a href="https://mempool.space/" class="text-link" target="_blank" rel="noopener">Inspect current Bitcoin fees</a>
      <div data-commands hidden>
        <h4>Preview the transactions</h4><p>Check the wallet’s estimated total fees, change and 10,000-sat postage.</p>
        <p class="mn-hash"><code data-preview></code></p><button type="button" class="btn secondary" data-copy="preview">Copy preview command</button>
        <details><summary>Publish from my ord wallet</summary><p>This command spends BTC and broadcasts the commit and reveal. Run it once after reviewing the dry run. Keep the returned inscription ID.</p>
          <p class="mn-hash"><code data-publish></code></p><button type="button" class="btn secondary" data-copy="publish">Copy publish command</button>
        </details>
      </div>
      <p data-fee-feedback class="micro" role="status"></p>
      <h4>Connect the receipt</h4>
      <label>Inscription ID from ord<input data-id type="text" spellcheck="false" autocomplete="off" maxlength="66" placeholder="Reveal transaction ID followed by i0"></label>
      <div class="mn-actions"><button type="button" class="btn secondary" data-match>Check inscription</button><span data-verified hidden><a class="btn primary" data-verify>Verify this launch</a> <a class="mn-link" data-owner-receipt hidden>Sign the confirmed Bitcoin transactions</a></span></div>
      <p data-result role="status"></p>
    </section>`;
    const get = name => container.querySelector('[data-' + name + ']');
    get('name').textContent = filename + ' · ' + bytes.length.toLocaleString('en-US') + ' bytes';
    get('sha').textContent = digest;
    const encoded = btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
    // Only base64 and a digest-derived filename enter this shell command. Exclusive
    // creation protects an existing registration in the wallet's working directory.
    get('prepare').textContent = `node -e "require('node:fs').writeFileSync('${filename}',Buffer.from('${encoded}','base64'),{flag:'wx'})"`;
    get('fee').addEventListener('input', () => {
      const field = get('fee');
      const rate = feeRate(field.value.trim());
      get('commands').hidden = !rate;
      field.setAttribute('aria-invalid', String(Boolean(field.value && !rate)));
      get('fee-feedback').textContent = field.value && !rate ? 'Enter a positive decimal fee rate.' : '';
      if (!rate) return;
      const command = 'ord --chain mainnet wallet inscribe --fee-rate ' + rate + ' --postage 10000sat --file ' + filename;
      get('preview').textContent = command + ' --dry-run';
      get('publish').textContent = command;
    }, { signal });
    for (const button of container.querySelectorAll('[data-copy]')) {
      button.addEventListener('click', async () => {
        const command = get(button.dataset.copy).textContent;
        try {
          await navigator.clipboard.writeText(command);
          if (!signal.aborted) get('fee-feedback').textContent = 'Command copied.';
        } catch {
          if (!signal.aborted) get('fee-feedback').textContent = 'Select the command above to copy it.';
        }
      }, { signal });
    }
    let checking;
    let matchingId;
    const reset = () => {
      checking?.abort();
      get('match').disabled = false; matchingId = undefined;
      get('verified').hidden = true; get('verify').removeAttribute('href');
      get('result').textContent = '';
    };
    get('id').addEventListener('input', reset, { signal });
    get('id').addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); get('match').click(); }
    }, { signal });
    get('match').addEventListener('click', async () => {
      reset();
      const id = get('id').value.trim().toLowerCase();
      if (!validId.test(id)) {
        get('result').textContent = 'Enter the full reveal transaction ID followed by i0.';
        get('id').focus();
        return;
      }
      checking = new AbortController();
      const active = AbortSignal.any([signal, checking.signal]);
      get('match').disabled = true;
      get('result').textContent = 'Reading the reveal and comparing its bytes with your launch file…';
      try {
        const { getBitcoinTransaction } = await import('./mainnet-bitcoin.mjs');
        const tx = await getBitcoinTransaction(id, { signal: active });
        if (active.aborted) return;
        const [inscription] = tx.inscriptions;
        if (tx.inscriptions.length !== 1 || inscription.id !== id || !inscription.canonicalEnvelope ||
          inscription.contentType !== 'application/json' || !sameBytes(bytes, inscription.body)) {
          throw Error('The inscription does not contain this exact launch file.');
        }
        matchingId = id;
        const { rememberLaunch } = await import('../mainnet/registry.mjs');
        if (active.aborted) return;
        void rememberLaunch(id, { config: launch.manifest.config, configHash: launch.manifest.configHash, publish: tx.confirmed && tx.confirmations >= 6 }).catch(() => {});

        const href = typeof verifyHref === 'function' ? verifyHref(id) : (verifyHref || '#/mainnet-proof/') + id;
        if (typeof href !== 'string' || !href.startsWith('#/')) throw Error('Invalid proof route.');
        get('verify').href = href;
        get('owner-receipt').hidden = !launch.attestation || !tx.confirmed || tx.confirmations < 6;
        get('owner-receipt').href = '#/bitcoin-receipt/' + encodeURIComponent(id);
        get('verified').hidden = false;
        get('result').textContent = tx.confirmed
          ? 'The Bitcoin witness commitment matches your launch file. Confirmations: ' + tx.confirmations + '.'
          : 'The mempool reveal contains your launch file. Waiting for Bitcoin confirmation.';
      } catch (error) {
        if (!active.aborted) get('result').textContent = error.message;
      } finally {
        if (!active.aborted) get('match').disabled = false;
      }
    }, { signal });
    get('verify').addEventListener('click', () => { if (matchingId) onInscription?.(matchingId); }, { signal });
  }
  render().catch(error => {
    if (!signal.aborted) {
      container.innerHTML = '<p role="status"></p>';
      container.firstElementChild.textContent = error.message;
    }
  });
  return () => abort.abort();
}
