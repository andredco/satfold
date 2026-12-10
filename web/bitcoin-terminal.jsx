import React, { useCallback, useEffect, useRef, useState } from 'react';
import { decimal, Export } from './proof-controls.jsx';
import { parseBitcoinCommand, terminalCommands } from '../mainnet/bitcoin-terminal-commands.mjs';
import './bitcoin-terminal.css';

const indexCommands = ['blocks', 'fees', 'mempool'];
const loaders = {
  blocks: 'getRecentBitcoinBlocks',
  fees: 'getBitcoinFeeEstimates',
  mempool: 'getBitcoinMempool',
  tip: 'getBitcoinTip',
  block: 'getBitcoinBlock',
  tx: 'getBitcoinTransaction',
  inscription: 'getBitcoinTransaction',
  lookup: 'lookupBitcoin',
};
const number = (v) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 }).format(v);
const utc = (time) =>
  new Date(time).toLocaleTimeString('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit' });
const shorten = (hash) => hash.slice(0, 9) + '…' + hash.slice(-8);
const shareUrl = (command) => '#/terminal/' + encodeURIComponent(command);

async function execute(command, argument, signal) {
  if (command === 'help') return { type: 'help' };
  if (command === 'verify') {
    const { inspectMainnetLaunch } = await import('./profile-mainnet.mjs');
    const result = await inspectMainnetLaunch({ inscriptionId: argument, signal });
    return { type: 'registration', ...result };
  }
  const api = await import('./mainnet-bitcoin.mjs');
  const load = api[loaders[command]];
  const result = await load(...(argument ? [argument] : []), { signal });
  return { type: command, ...result };
}

function Source({ url }) {
  return (
    <a href={url.replace(/\/api$/, '')} target="_blank" rel="noreferrer">
      {new URL(url).hostname} ↗
    </a>
  );
}
function RecordLinks({ command, source, children }) {
  return (
    <div className="bt-record-links">
      <a href={shareUrl(command)}>Permalink</a>
      {children}
      {source && <Source url={source} />}
    </div>
  );
}
function Details({ rows }) {
  return (
    <dl className="bt-details">
      {rows
        .filter(([, value]) => value !== null && value !== undefined)
        .map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{String(value)}</dd>
          </div>
        ))}
    </dl>
  );
}

function BlockList({ blocks, run }) {
  return (
    <div className="bt-block-scroll">
      <table className="bt-block-table">
        <thead>
          <tr>
            <th>Block</th>
            <th>Time · UTC</th>
            <th>Transactions</th>
            <th>Capacity</th>
          </tr>
        </thead>
        <tbody>
          {blocks.map((block) => {
            const fill = Math.round(block.weight / 40000);
            return (
              <tr key={block.hash}>
                <td>
                  <button
                    type="button"
                    title={'Verify block ' + block.height}
                    onClick={() => run('block ' + block.height)}
                  >
                    {number(block.height)} <span aria-hidden="true">↗</span>
                  </button>
                </td>
                <td>{utc(block.timestamp * 1000)}</td>
                <td>{number(block.transactions)}</td>
                <td>
                  <div className="bt-fill">
                    <i aria-hidden="true" style={{ '--used': fill + '%' }} />
                    <span>{fill}%</span>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ChainRecord({ record, run, command }) {
  const tx = record.type === 'transaction';
  const title = tx
    ? record.confirmed
      ? 'Confirmed transaction'
      : 'Transaction in mempool'
    : 'Block ' + number(record.height);
  const inscriptions = (record.inscriptions || []).map(({ body, ...rest }) => rest);
  const shown =
    record.requestedIndex != null ? [inscriptions[record.requestedIndex]] : inscriptions.slice(0, 6);
  const rows = [
    [tx ? 'Transaction ID' : 'Block hash', tx ? record.txid : record.blockHash],
    ['Confirmations', number(record.confirmations)],
    ['Proof of work', record.proofOfWorkVerified ? 'Header hash meets its target' : null],
    ['Merkle inclusion', tx && record.merkleVerified ? 'Transaction matched the block’s Merkle root' : null],
    [
      'Witness commitment',
      record.witnessVerified ? 'Reveal bytes matched the BIP141 witness commitment' : null,
    ],
    [
      'Block sources',
      record.proofOfWorkVerified
        ? record.crossChecked
          ? 'Active block matched across two indexes'
          : 'Active block returned by one index'
        : null,
    ],
    ['Mined', record.timestamp ? new Date(record.timestamp * 1000).toUTCString() : null],
    ['Transactions', tx ? null : number(record.txCount)],
    ['Merkle root', record.merkleRoot],
  ];
  return (
    <>
      <h3>{title}</h3>
      <Details rows={rows} />
      {tx && record.confirmed && (
        <button type="button" className="bt-inline" onClick={() => run('block ' + record.blockHeight)}>
          Inspect block {number(record.blockHeight)} →
        </button>
      )}
      {shown.map((i) => (
        <div className="bt-inscription" key={i.id}>
          <strong>Inscription {i.index}</strong>
          <Details
            rows={[
              ['Inscription ID', i.id],
              ['Content', (i.contentType || 'Unspecified type') + ' · ' + number(i.bodySize) + ' bytes'],
            ]}
          />
          {i.index === 0 && (
            <button type="button" className="bt-inline" onClick={() => run('verify ' + i.id)}>
              Check Satfold registration →
            </button>
          )}
        </div>
      ))}
      {record.requestedIndex == null && inscriptions.length > shown.length && (
        <p>
          Showing {shown.length} of {number(inscriptions.length)} inscriptions. Download the record for the
          complete index.
        </p>
      )}
      {tx && (
        <details className="bt-outputs">
          <summary>{number(record.outputs.length)} transaction outputs</summary>
          {record.outputs.slice(0, 10).map((out) => (
            <div key={out.index}>
              <span>{out.address || 'Script output'}</span>
              <b>{number(Number(out.valueSats))} sats</b>
            </div>
          ))}
          {record.outputs.length > 10 && <p>First ten outputs shown. The record includes every output.</p>}
        </details>
      )}
      <RecordLinks command={command}>
        <a href={record.explorerUrl} target="_blank" rel="noreferrer">
          Explorer ↗
        </a>
        <Export
          file={'satfold-bitcoin-' + (record.txid || record.blockHash) + '.json'}
          data={tx ? { ...record, inscriptions } : record}
        >
          Export evidence ↓
        </Export>
      </RecordLinks>
    </>
  );
}
function Output({ item, run }) {
  if (item.pending)
    return (
      <p className="bt-pending" role="status">
        Reading Bitcoin mainnet<span aria-hidden="true">…</span>
      </p>
    );
  if (item.error)
    return (
      <p className="bt-error" role="status">
        {item.error}
      </p>
    );
  const result = item.result;
  switch (result.type) {
    case 'blocks':
      return (
        <>
          <BlockList blocks={result.blocks} run={run} />
          <RecordLinks command="blocks" source={result.source} />
        </>
      );
    case 'fees':
      return (
        <>
          <h3>Estimated confirmation fees</h3>
          <Details
            rows={result.estimates.map(({ target, rate }) => [
              target + (target === 1 ? ' block' : ' blocks'),
              number(rate) + ' sat/vB',
            ])}
          />
          <p>
            Multiply the rate by your transaction’s virtual size to estimate its fee in sats. Confirmation
            timing depends on future blocks.
          </p>
          <RecordLinks command="fees" source={result.source} />
        </>
      );
    case 'mempool':
      return (
        <>
          <h3>Mempool snapshot</h3>
          <Details
            rows={[
              ['Pending transactions', number(result.transactions)],
              ['Virtual size', number(result.vbytes) + ' vB'],
              ['Total fees', decimal(result.totalFeeSats, 8) + ' BTC'],
            ]}
          />
          <p>
            These are transactions seen by this provider’s node. Other nodes can have a different backlog.
          </p>
          <RecordLinks command="mempool" source={result.source} />
        </>
      );
    case 'help':
      return (
        <>
          <h3>Console commands</h3>
          <dl className="bt-help-list">
            {terminalCommands.map(([name, hint]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{hint}</dd>
              </div>
            ))}
          </dl>
          <p>
            Paste a block height, hash, transaction or inscription ID directly. Use ↑ and ↓ to recall earlier
            commands. Ctrl+C cancels a read.
          </p>
        </>
      );
    case 'registration':
      return (
        <>
          <h3>
            {result.ok
              ? result.directoryEligible
                ? 'Launch genesis verified'
                : 'Legacy registration verified'
              : result.status === 'incomplete'
                ? 'Evidence incomplete'
                : 'Launch verification failed'}
          </h3>
          {result.eligibilityReason && <p>{result.eligibilityReason}</p>}
          <ol className="bt-checks">
            {result.checks.map((check) => (
              <li key={check.id}>
                <span data-status={check.status}>{check.status}</span>
                <div>
                  {check.label}
                  <small>{check.detail}</small>
                </div>
              </li>
            ))}
          </ol>
          <RecordLinks command={item.command}>
            <a href={'#/mainnet-proof/' + result.inscriptionId}>Open verification report →</a>
            {result.ok && result.directoryEligible && (
              <a href={'#/token/' + result.inscriptionId}>Open market →</a>
            )}
            <Export file="satfold-registration.json" data={result}>
              Export evidence ↓
            </Export>
          </RecordLinks>
        </>
      );
    default:
      return <ChainRecord record={result} run={run} command={item.command} />;
  }
}

const guide = [
  ['blocks', 'Recent blocks'],
  ['fees', 'Fee estimates'],
  ['mempool', 'Mempool backlog'],
  ['block ', 'Block lookup'],
  ['tx ', 'Transaction proof'],
  ['inscription ', 'Inscription witness'],
  ['verify ', 'Launch registration'],
];
const hints = {
  block: 'height or block hash',
  tx: 'transaction ID',
  inscription: 'inscription ID',
  verify: 'genesis inscription ID',
};
const snapshotLabels = [
  ['Chain height', 'Latest indexed block'],
  ['Next block', 'Estimated fee'],
  ['Mempool', 'Pending transactions'],
];
function Snapshot({ feed, busy, refresh }) {
  const latest = feed.blocks?.blocks[0];
  const rate = feed.fees?.estimates[0].rate;
  const total = feed.mempool?.transactions;
  const stats = [
    latest ? number(latest.height) : '—',
    rate != null ? number(rate) : '—',
    total != null ? number(total) : '—',
  ];
  return (
    <section className="bt-snapshot" aria-label="Bitcoin network snapshot">
      {snapshotLabels.map(([label, hint], i) => (
        <div className="bt-metric" key={label}>
          <span>{label}</span>
          <strong>
            {stats[i]}
            {i === 1 && rate != null && <small> sat/vB</small>}
          </strong>
          <span>{hint}</span>
        </div>
      ))}
      <div className="bt-refresh">
        <button type="button" disabled={busy} onClick={refresh} title="Refresh network snapshot">
          {busy ? 'Reading…' : '↻ Refresh'}
        </button>
        <span>{feed.observed ? 'Checked ' + utc(feed.observed) + ' UTC' : 'Connecting to indexes'}</span>
      </div>
    </section>
  );
}

export function BitcoinTerminal({ initial = '' }) {
  const [feed, setFeed] = useState({}),
    [polling, setPolling] = useState(false);
  const [input, setInput] = useState(''),
    [entries, setEntries] = useState([]),
    [busy, setBusy] = useState(false);
  const current = useRef(null),
    poll = useRef(null),
    counter = useRef(0);
  const log = useRef(null),
    field = useRef(null),
    previous = useRef([]),
    historyIndex = useRef(0),
    draft = useRef('');
  const initialBlocks = useRef(!initial),
    latestFeed = useRef({});
  const refresh = useCallback(async () => {
    if (poll.current) return;
    const controller = new AbortController();
    poll.current = controller;
    setPolling(true);
    try {
      const results = await Promise.allSettled(
        indexCommands.map((command) => execute(command, undefined, controller.signal)),
      );
      if (controller.signal.aborted) return;
      const next = { observed: Date.now() };
      results.forEach((r, i) => {
        if (r.status === 'fulfilled') next[indexCommands[i]] = r.value;
      });
      latestFeed.current = next;
      setFeed(next);
      if (initialBlocks.current) {
        initialBlocks.current = false;
        const first = results[0];
        setEntries((old) =>
          [
            {
              id: 0,
              command: 'blocks',
              time: next.observed,
              ...(first.status === 'fulfilled' ? { result: first.value } : { error: first.reason.message }),
            },
            ...old,
          ].slice(-16),
        );
      }
    } finally {
      if (!controller.signal.aborted) {
        poll.current = null;
        setPolling(false);
      }
    }
  }, []);
  const cancel = useCallback(() => {
    if (!current.current) return;
    const { controller, id } = current.current;
    controller.abort();
    current.current = null;
    setBusy(false);
    setEntries((old) =>
      old.map((e) => (e.id === id ? { ...e, pending: false, error: 'Read cancelled.' } : e)),
    );
  }, []);
  const run = useCallback(
    async (command) => {
      const text = command.trim();
      if (!text) return;
      cancel();
      previous.current = [...previous.current.filter((p) => p !== text), text].slice(-32);
      historyIndex.current = previous.current.length;
      draft.current = '';
      setInput('');
      const id = ++counter.current,
        time = Date.now(),
        controller = new AbortController();
      let parsed;
      try {
        parsed = parseBitcoinCommand(text);
      } catch (e) {
        setEntries((old) => [...old, { id, time, command: text, error: e.message }].slice(-16));
        return;
      }
      if (parsed.command === 'clear') {
        initialBlocks.current = false;
        setEntries([]);
        return;
      }
      current.current = { id, controller };
      setBusy(true);
      setEntries((old) => [...old, { id, time, command: text, pending: true }].slice(-16));
      try {
        const snapshot = latestFeed.current;
        const cached =
          indexCommands.includes(parsed.command) &&
          Date.now() - snapshot.observed < 15000 &&
          snapshot[parsed.command];
        const result = cached || (await execute(parsed.command, parsed.argument, controller.signal));
        if (!controller.signal.aborted)
          setEntries((old) => old.map((e) => (e.id === id ? { ...e, result, pending: false } : e)));
      } catch (error) {
        if (!controller.signal.aborted)
          setEntries((old) =>
            old.map((e) =>
              e.id === id ? { ...e, error: error.message || 'The request failed.', pending: false } : e,
            ),
          );
      } finally {
        if (!controller.signal.aborted) {
          current.current = null;
          setBusy(false);
        }
      }
    },
    [cancel],
  );
  useEffect(() => {
    refresh();
    if (initial) run(initial);
    const clock = setInterval(() => {
      if (!document.hidden) refresh();
    }, 60_000);
    return () => {
      clearInterval(clock);
      poll.current?.abort();
      poll.current = null;
      current.current?.controller.abort();
    };
  }, [initial, refresh, run]);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [entries]);
  function keyboard(e) {
    if (e.key === 'Escape') {
      setInput('');
      return;
    }
    if (e.ctrlKey && e.key.toLowerCase() === 'c' && busy) {
      e.preventDefault();
      cancel();
      return;
    }
    if (!['ArrowUp', 'ArrowDown'].includes(e.key) || !previous.current.length) return;
    e.preventDefault();
    if (historyIndex.current === previous.current.length) draft.current = input;
    historyIndex.current = Math.max(
      0,
      Math.min(previous.current.length, historyIndex.current + (e.key === 'ArrowUp' ? -1 : 1)),
    );
    setInput(previous.current[historyIndex.current] ?? draft.current);
  }
  function choose(cmd) {
    if (!cmd.endsWith(' ')) {
      run(cmd);
      return;
    }
    setInput(cmd);
    field.current?.focus();
  }
  const partial = feed.observed && indexCommands.some((key) => !feed[key]);
  const filled = input.trim().toLowerCase();
  return (
    <article className="bt-terminal">
      <header className="bt-title">
        <div>
          <div className="bt-overline">
            <i aria-hidden="true" />
            Bitcoin mainnet
          </div>
          <h1>Bitcoin terminal</h1>
          <p>Follow the chain, inspect an inscription and verify the Bitcoin record behind a launch.</p>
        </div>
        <a href="#/docs">Protocol docs ↗</a>
      </header>
      <Snapshot feed={feed} busy={polling} refresh={refresh} />
      {partial && (
        <p className="bt-feed-error" role="status">
          Some network readings are unavailable. Refresh to retry the public indexes.
        </p>
      )}
      <div className="bt-workbench">
        <section className="bt-console" aria-label="Bitcoin command console">
          <header>
            <h2>
              <span aria-hidden="true">❯_</span> Chain console
            </h2>
            {busy ? (
              <button type="button" onClick={cancel}>
                Cancel read
              </button>
            ) : (
              <button type="button" disabled={!entries.length} onClick={() => run('clear')}>
                Clear
              </button>
            )}
          </header>
          <div className="bt-log" tabIndex="0" aria-label="Command output" ref={log} role="region">
            {!entries.length && (
              <div className="bt-empty">
                {initialBlocks.current ? 'Reading recent blocks…' : 'Console cleared. Run a command below.'}
              </div>
            )}
            {entries.map((item) => (
              <div key={item.id} className="bt-entry">
                <div className="bt-echo">
                  <span>
                    <i aria-hidden="true">❯</i> {item.command}
                  </span>
                  <time dateTime={new Date(item.time).toISOString()}>{utc(item.time)} UTC</time>
                </div>
                <Output item={item} run={run} />
              </div>
            ))}
          </div>
          <form
            className="bt-prompt"
            onSubmit={(e) => {
              e.preventDefault();
              run(input);
            }}
          >
            <label htmlFor="btc-command" title="Bitcoin command">
              <span aria-hidden="true">❯</span>
              <span className="bt-sr">Bitcoin command</span>
            </label>
            <input
              ref={field}
              id="btc-command"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={keyboard}
              placeholder="Type a command or paste a record ID"
              aria-describedby="bt-hint"
              maxLength="150"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck="false"
              autoComplete="off"
            />
            <button type="submit" disabled={!input.trim()}>
              Run ↵
            </button>
          </form>
          <p className="bt-keyboard" id="bt-hint">
            {hints[filled]
              ? 'Enter a ' + hints[filled] + ', then press Enter.'
              : 'Enter to run · ↑ ↓ for history'}
          </p>
        </section>
        <aside className="bt-guide">
          <h2>Commands</h2>
          <div>
            {guide.map(([cmd, label]) => (
              <button key={cmd} type="button" onClick={() => choose(cmd)}>
                <strong>{cmd.trim()}</strong>
                <span>{label}</span>
                <i aria-hidden="true">↗</i>
              </button>
            ))}
          </div>
          <button className="bt-guide-help" type="button" onClick={() => run('help')}>
            Command help →
          </button>
        </aside>
      </div>
      <footer className="bt-notes">
        Confirmed transaction reads check the block header and Merkle inclusion. Run{' '}
        <button type="button" onClick={() => choose('verify ')}>
          verify
        </button>{' '}
        to inspect the launch and its signature evidence.
      </footer>
    </article>
  );
}
