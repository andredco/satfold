import React, { useId } from 'react';

export function SummaryRows({ rows }) {
  return (
    <dl className="buy-estimate">
      {rows
        .filter(([, v]) => v != null)
        .map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
    </dl>
  );
}
export function AmountField({ value, onChange, unit, label, disabled }) {
  const id = useId();
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <div className="buy-amount">
        <input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          maxLength={30}
          placeholder="0.00"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          required
        />
        <span>{unit}</span>
      </div>
    </>
  );
}
export function saved(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}
export async function exclusive(key, action) {
  if (!navigator.locks)
    throw Error(
      'Wallet checkout needs a secure browser with transaction locking. Open Satfold in a current browser.',
    );
  return navigator.locks.request(key, { ifAvailable: true }, (lock) => {
    if (!lock) throw Error('This order is open in another tab.');
    return action();
  });
}
