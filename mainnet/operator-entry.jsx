import React, { lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { Buffer } from 'buffer';
import { WalletConnect } from '../web/wallet-connect.jsx';
import '../web/style.css';
import '../web/mainnet.css';
import '../web/workspace.css';
import '../web/satfold.css';

globalThis.Buffer ??= Buffer;
const OperatorPanel = lazy(() => import('./OperatorPanel.jsx'));
createRoot(document.getElementById('operator')).render(
  <main className="ws-inner">
    <header className="mn-actions"><WalletConnect /></header>
    <Suspense fallback={<p role="status">Opening configuration…</p>}><OperatorPanel /></Suspense>
  </main>,
);
