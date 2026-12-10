import './token-market.css';
import React, { useEffect, useId, useState } from 'react';
import { readMarketHistory } from '../mainnet/market-history.mjs';
import { useLookup } from './proof-controls.jsx';

const number = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 5, useGrouping: false });
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const W = 640,
  H = 238,
  left = 8,
  right = 544,
  top = 13,
  bottom = 210;
function priceText(value, unit) {
  return number.format(unit === 'sats' ? value * 1e8 : value);
}
function ChartPlot({ rows, curve, symbol, unit, observation }) {
  const [cursor, setCursor] = useState(null);
  const gradient = useId();
  const active = cursor == null ? observation || rows.at(-1) : rows[Math.min(cursor, rows.length - 1)];
  const first = rows[0],
    last = rows.at(-1);
  const keyX = curve ? 'reserve' : 'time';
  const resting = observation
    ? rows.reduce(
        (best, row, i) =>
          Math.abs(row.reserve - observation.reserve) < Math.abs(rows[best].reserve - observation.reserve)
            ? i
            : best,
        0,
      )
    : rows.length - 1;
  const low = Math.min(...rows.map((row) => (curve ? row.price : row.low)));
  const high = Math.max(...rows.map((row) => (curve ? row.price : row.high)));
  const pad = Math.max((high - low) * 0.09, high * 0.00001);
  const min = Math.max(0, low - pad),
    max = high + pad;
  const x = (row) =>
    first[keyX] === last[keyX]
      ? (left + right) / 2
      : left + 5 + ((row[keyX] - first[keyX]) / (last[keyX] - first[keyX])) * (right - left - 10);
  const y = (value) => bottom - ((value - min) / (max - min)) * (bottom - top);
  const line = curve
    ? rows.map((row, i) => (i ? 'L' : 'M') + x(row).toFixed(2) + ' ' + y(row.price).toFixed(2)).join(' ')
    : '';
  let candleWidth = 9;
  if (!curve && rows.length > 1)
    candleWidth = Math.max(1, Math.min(11, ...rows.slice(1).map((row, i) => (x(row) - x(rows[i])) * 0.65)));
  function point(e) {
    const rect = e.currentTarget.getBoundingClientRect();
    const target = ((e.clientX - rect.left) / rect.width) * W;
    let nearest = 0;
    rows.forEach((row, i) => {
      if (Math.abs(x(row) - target) < Math.abs(x(rows[nearest]) - target)) nearest = i;
    });
    setCursor(nearest);
  }
  const label = (row) =>
    curve ? number.format(row.reserve) + ' WBTC in reserve' : date.format(row.time * 1000);
  return (
    <figure className="km-plot">
      <svg
        viewBox={'0 0 ' + W + ' ' + H}
        role="img"
        aria-label={
          (curve ? 'Launch curve' : 'Price candles') +
          ' for ' +
          symbol +
          ' in ' +
          unit +
          '. Use the left and right arrows to inspect observations.'
        }
        tabIndex="0"
        onPointerMove={point}
        onPointerDown={point}
        onPointerLeave={() => setCursor(null)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            setCursor((i) =>
              Math.min(rows.length - 1, Math.max(0, (i ?? resting) + (e.key === 'ArrowLeft' ? -1 : 1))),
            );
          }
        }}
      >
        <defs>
          <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
            <stop stopColor="#ffa352" stopOpacity=".48" />
            <stop offset="1" stopColor="#f49744" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0, 1, 2, 3].map((i) => {
          const val = max - ((max - min) * i) / 3;
          return (
            <g key={i}>
              <line x1={left} x2={right} y1={y(val)} y2={y(val)} stroke="#514d51" strokeDasharray="3 4" />
              <text x={right + 7} y={y(val) + 4}>
                {priceText(val, unit)}
              </text>
            </g>
          );
        })}
        {curve ? (
          <>
            <path
              d={line + ' L' + x(last) + ' ' + bottom + ' L' + x(first) + ' ' + bottom + ' Z'}
              fill={'url(#' + gradient + ')'}
            />
            <path
              d={line}
              className="km-curve-line"
              pathLength="1"
              fill="none"
              stroke="#ffad63"
              strokeWidth="2.5"
            />
          </>
        ) : (
          rows.map((row) => {
            const color = row.close >= row.open ? '#a994ee' : '#ff9a72';
            return (
              <g key={row.time} stroke={color}>
                <line x1={x(row)} x2={x(row)} y1={y(row.high)} y2={y(row.low)} />
                <rect
                  x={x(row) - candleWidth / 2}
                  y={Math.min(y(row.open), y(row.close))}
                  width={candleWidth}
                  height={Math.max(1.6, Math.abs(y(row.open) - y(row.close)))}
                  fill={color}
                />
              </g>
            );
          })
        )}
        <line x1={x(active)} x2={x(active)} y1={top} y2={bottom} stroke="#c5bdc4" strokeDasharray="2 5" />
        {curve && (
          <circle
            cx={x(active)}
            cy={y(active.price)}
            r="4"
            fill={cursor == null ? '#b497fd' : '#efa45e'}
            stroke="white"
            strokeWidth="2"
          />
        )}
        {observation && (
          <circle cx={x(observation)} cy={y(observation.price)} r="3.6" fill="#c9a9ff">
            <title>Current finalized pool price</title>
          </circle>
        )}
        <text x={left} y={H - 7}>
          {label(first)}
        </text>
        {first !== last && (
          <text textAnchor="end" x={right} y={H - 7}>
            {label(last)}
          </text>
        )}
      </svg>
      <figcaption className="km-figure-foot">
        <span>{label(active)}</span>
        <strong>
          {curve
            ? priceText(active.price, unit) + ' ' + unit + ' / token'
            : 'Close ' + priceText(active.close, unit) + ' ' + unit}
        </strong>
      </figcaption>
      {!curve && (
        <div className="km-price-legend">
          Open {priceText(active.open, unit)} · High {priceText(active.high, unit)} · Low{' '}
          {priceText(active.low, unit)}
        </div>
      )}
    </figure>
  );
}

export function SharedChart({ market, symbol }) {
  const [tab, setTab] = useState(market.isMigrated ? 'Price history' : 'Launch curve'),
    [bucket, setBucket] = useState('minute');
  const history = useLookup();
  const get = () => history.run((signal) => readMarketHistory(market, bucket, signal));
  useEffect(() => {
    if (tab === 'Price history') get();
  }, [market, bucket, tab]);
  const curve = tab === 'Launch curve';
  const rows = curve ? market.curve : history.value;
  const currentPrice = market.spot || history.value?.at(-1)?.close;
  const observed =
    curve && !market.isMigrated && market.spot
      ? { reserve: Number(market.quoteReserve) / 10 ** market.quoteDecimals, price: market.spot }
      : null;
  const unit = currentPrice && currentPrice < 0.00001 ? 'sats' : 'WBTC';
  return (
    <section className="km-price" aria-label="Shared WBTC market chart">
      <div className="km-price-header">
        <h2>Market price</h2>
        <small>{market.isMigrated ? 'Meteora DAMM v2' : 'Meteora DBC'}</small>
      </div>
      <strong className="km-price-number">{currentPrice ? priceText(currentPrice, unit) : '—'}</strong>
      <div className="km-price-legend">
        {unit === 'sats' ? 'Sats of WBTC' : 'WBTC'} per {symbol} ·{' '}
        {market.spot ? 'Finalized pool price' : 'Last indexed close'}
      </div>
      <div className="km-chart-nav">
        <div role="group" aria-label="Chart view">
          {['Price history', 'Launch curve'].map((x) => (
            <button key={x} type="button" aria-pressed={tab === x} onClick={() => setTab(x)}>
              {x}
            </button>
          ))}
        </div>
        {!curve && (
          <div role="group" aria-label="Candle interval">
            {[
              ['minute', '1m'],
              ['hour', '1h'],
              ['day', '1d'],
            ].map(([v, label]) => (
              <button type="button" key={v} aria-pressed={v === bucket} onClick={() => setBucket(v)}>
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
      {rows?.length ? (
        <ChartPlot
          key={tab + bucket}
          rows={rows}
          curve={curve}
          symbol={symbol}
          unit={unit}
          observation={observed}
        />
      ) : (
        <div className="km-unavailable" role="status">
          <strong>
            {history.busy
              ? 'Reading trade history…'
              : history.error || 'No indexed trades for this interval yet.'}
          </strong>
          {!history.busy && (
            <div>
              <button className="km-retry" onClick={get}>
                Retry history
              </button>{' '}
              <button className="km-retry" onClick={() => setTab('Launch curve')}>
                View launch curve
              </button>
            </div>
          )}
        </div>
      )}
      <p className="km-chart-info">
        {curve
          ? market.isMigrated
            ? 'Historical launch configuration. This pool has graduated to DAMM v2.'
            : 'The purple dot marks the finalized pool price. Follow the curve to inspect how the price changes as buyers add WBTC.'
          : 'Candles show indexed trades on this pool. Routed checkouts can use other venues and include funding costs.'}
      </p>
      <div className="km-links">
        <a href={'https://explorer.solana.com/address/' + market.marketPool} target="_blank" rel="noreferrer">
          Pool account ↗
        </a>
        {!curve && (
          <a
            href={'https://www.geckoterminal.com/solana/pools/' + market.marketPool}
            target="_blank"
            rel="noreferrer"
          >
            Candle source ↗
          </a>
        )}
      </div>
    </section>
  );
}
