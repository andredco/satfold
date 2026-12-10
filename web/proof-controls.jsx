import React, { useCallback, useEffect, useRef, useState } from 'react';

// A newer search wins even if the previous RPC call finishes afterwards.
export function useLookup() {
  const pending = useRef();
  const [result, setResult] = useState({});
  useEffect(() => () => pending.current?.abort(), []);
  const run = useCallback(async (read) => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setResult({ busy: true });
    try {
      const value = await read(controller.signal);
      if (!controller.signal.aborted) setResult({ value });
    } catch (error) {
      if (!controller.signal.aborted) setResult({ error: error.message || 'Request failed. Try again.' });
    }
  }, []);
  return { ...result, run };
}
export function Notice({ job, loading }) {
  return (
    <span role="status" className="mn-message">
      {job.busy ? loading : job.error}
    </span>
  );
}
export function Fields({ rows }) {
  return (
    <dl className="mn-details">
      {rows
        .filter(([, value]) => value != null && value !== '')
        .map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{String(value)}</dd>
          </div>
        ))}
    </dl>
  );
}
export function External({ href, children }) {
  return (
    <a className="mn-link" href={href} target="_blank" rel="noopener noreferrer">
      {children} <span aria-hidden="true">↗</span>
    </a>
  );
}
export function Export({ file, data, children }) {
  function save() {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(data, (_key, v) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n'], {
        type: 'application/json',
      }),
    );
    const link = Object.assign(document.createElement('a'), { href: url, download: file });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <button className="mn-link" type="button" onClick={save}>
      {children}
    </button>
  );
}
export function decimal(raw, places) {
  if (!/^\d+$/.test(String(raw)) || !Number.isInteger(places) || places < 0 || places > 18)
    return 'Unavailable';
  if (!places) return String(raw);
  const s = String(raw).padStart(places + 1, '0');
  const fraction = s.slice(-places).replace(/0+$/, '');
  return s.slice(0, -places) + (fraction && '.' + fraction);
}
export function Heading({ title, children }) {
  return (
    <header className="mn-header">
      <h1>{title}</h1>
      <p className="subtitle">{children}</p>
    </header>
  );
}
export function Panel({ title, children }) {
  return (
    <section className="mn-box">
      <h2>{title}</h2>
      {children}
    </section>
  );
}
