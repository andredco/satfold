import React, { useState } from 'react';
import { artworkBase64, downloadFile } from './launch-draft.mjs';
import { checkHostedMetadata, makeMetadata } from '../mainnet/token-metadata.mjs';
const endpoint = () => new URL('api/mainnet/token-media', document.baseURI);

export async function mediaStatus(signal) {
  try {
    const response = await fetch(endpoint(), { signal, cache: 'no-store' });
    if (response.ok) return await response.json();
  } catch {
    /* Existing hosted metadata and exports work on static deployments. */
  }
  return { enabled: false };
}
export function PublishArtwork({ draft, art, service, savedUri, onPublished }) {
  const [uri, setUri] = useState(savedUri || ''),
    [image, setImage] = useState(''),
    [busy, setBusy] = useState(''),
    [message, setMessage] = useState('');
  async function check(url) {
    const ready = await checkHostedMetadata(url, draft, art);
    onPublished(ready, true);
  }
  async function task(kind, fn) {
    setBusy(kind);
    setMessage('');
    try {
      await fn();
    } catch (e) {
      setMessage(e.message || 'The metadata could not be checked.');
    } finally {
      setBusy('');
    }
  }
  async function publish() {
    const response = await fetch(endpoint(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...draft, artwork: await artworkBase64(art) }),
      signal: AbortSignal.timeout(85000),
    });
    const data = await response.json();
    if (!response.ok) throw Error(data.error || 'Could not publish artwork.');
    setUri(data.uri);
    setImage(data.image);
    onPublished(data, false);
    try {
      await check(data.uri);
    } catch {
      throw Error(
        'Pinned to IPFS. The public gateway is still resolving your metadata. Retry the check below.',
      );
    }
  }
  return (
    <section className="ls-publishing">
      <h3>Publish token metadata</h3>
      <p>
        {service.enabled
          ? 'Publish the reviewed details and artwork to public IPFS, then check the files before signing.'
          : 'Use public hosting for the artwork and metadata so wallets can display your token.'}
      </p>
      {service.enabled && (
        <button type="button" className="btn primary" disabled={!!busy} onClick={() => task('pin', publish)}>
          {busy === 'pin' ? 'Publishing & checking…' : 'Publish to IPFS'}
        </button>
      )}
      <details open={service.enabled && !uri ? undefined : true}>
        <summary>Use hosted metadata</summary>
        <p>
          Upload your artwork to your host, then save the matching metadata JSON there. Both files need public
          URLs accessible from this browser.
        </p>
        {art && (
          <>
            <button type="button" className="mn-link" onClick={() => downloadFile(art.name, art)}>
              Save artwork
            </button>
            <label>
              Public artwork URL
              <input
                value={image}
                onChange={(e) => setImage(e.target.value)}
                placeholder="https://…/art.png"
                type="url"
              />
            </label>
          </>
        )}
        <button
          type="button"
          className="btn secondary"
          disabled={!!busy || (art && !image.trim())}
          onClick={() =>
            task('export', async () => {
              downloadFile(draft.symbol + '-metadata.json', makeMetadata({ ...draft, image: image.trim() }));
            })
          }
        >
          Download metadata JSON
        </button>
        <label>
          Public metadata URL
          <input
            value={uri}
            onChange={(e) => setUri(e.target.value)}
            placeholder="https://…/metadata.json"
            type="url"
            maxLength={200}
          />
        </label>
        <button
          className="btn secondary"
          type="button"
          disabled={!uri.trim() || !!busy}
          onClick={() => task('check', () => check(uri.trim()))}
        >
          {busy === 'check' ? 'Checking files…' : 'Check hosted files'}
        </button>
      </details>
      <p className="ls-status" role="status">
        {message}
      </p>
    </section>
  );
}
