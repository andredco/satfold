# Kilnmark test kit

This kit creates real Bitcoin regtest inscriptions and SPL token transactions on a local Solana validator. Both endpoints are fixed to loopback. Test assets have no monetary value. The launch transaction binds the Bitcoin genesis rules and revokes the mint authority. Publication of the genesis inscription completes the issue.

## Reproduce the recorded journey

Use Node.js 26+, Bitcoin Core 32.1 (`bitcoind`, `bitcoin-cli`), ord 0.29.2, and Agave's `solana-test-validator` 4.3.2. Put the binaries on PATH or set `BITCOIND`, `BITCOIN_CLI`, `ORD`, and `SOLANA_TEST_VALIDATOR`. Run from the repository root.

```sh
npm ci --prefix demo
node demo/chains.mjs start
node demo/issue.mjs --request demo/first-firing.json --out ./my-evidence --journey
node demo/check-evidence.mjs ./my-evidence
node protocol/cli.mjs replay ./my-evidence/replay.json
node demo/chains.mjs stop
```

The journey issues 1,000,000 base units, allocates 250,000 to Bitcoin, sends 25,000 of the remaining units to another Solana wallet, and burns 10,000 into a Bitcoin claim. The recipient then transfers 500 units with an ML-DSA-44 signature. The kit rejects replayed claims, replayed transfers and an altered signed amount. New runs generate fresh keys, transaction IDs and times.

Omit `--journey` for a normal custom issue. The request accepts `name`, `symbol`, `totalSupply`, and `bitcoinAllocation`. Quantities are canonical integer strings with zero decimals. `--out` must be absent or empty. Optional `--base /path/to/evidence` sets the URL prefix of links inside the generated summary. Journey mode requires at least 25,000 Solana units. Normal issues require a positive Solana allocation.

## Verify the shipped evidence

```sh
npm ci --prefix demo
node demo/check-evidence.mjs public/evidence
node protocol/cli.mjs replay public/evidence/replay.json
```

The first command-line verifier requires `ord` on PATH or in `ORD`. It verifies the serialized transactions, containing Bitcoin block and witness commitments, inscribed event bodies, Solana signatures and mint/burn instructions, ML-DSA transfers, balances and duplicate rejections. The offline bundle records the local validator's finalized responses. It cannot establish canonical chain selection or finality by itself. The protocol scanner independently reads operator-selected nodes, which must retain the corresponding ledgers. A freshly generated chain will have different transactions from the archived example.

The local services use Bitcoin RPC port 29392, ord HTTP 29393 and Solana RPC 29510. Data, test wallets and signing keys are kept under `~/.kilnmark/local`. Set `KILNMARK_STATE_DIR` to select a private directory. The service manager targets this directory when stopping. Keep it outside the web root and source control. The public archive contains transaction evidence and public keys.

## Public checkpoint

The first-firing archive has a separate finalized Solana Devnet checkpoint. Use `node demo/check-anchor.mjs public/evidence` (no dependencies) or `node demo/check-evidence.mjs public/evidence --devnet` to hash the archive and compare it with the actual memo fetched from the official RPC. The receipt and explorer URL are in `public/evidence/devnet-anchor.json`. The checkpoint timestamps the archive digest. Its three Bitcoin inscriptions were mined on regtest, and the transactions that implement the test token ran on the local validator.

For an independent publication of a new archive, `node demo/anchor-devnet.mjs --key PATH_TO_DEVNET_KEY --dir EVIDENCE_DIRECTORY --pending PRIVATE_CANDIDATE_FILE` submits one memo to Devnet. This optional command requires explicit fee funding for that test key. Keep the candidate file to safely resume the same signed transaction after an interruption.
