# Satfold

A local Vite and React launchpad for Bitcoin inscriptions and WBTC markets on Solana. Each genesis splits a fixed one billion units equally between a Solana SPL mint and a Bitcoin-side ownership record. Native Bitcoin delivery uses `satfold/dbc-3`. Historical `satfold/dbc-2` launches retain registration-only Bitcoin allocations.

## Run the launchpad

Use Node 26 or later.

```sh
npm ci
npm run dev
```

Open [Satfold on localhost](http://127.0.0.1:5174/). The [technical guide](http://127.0.0.1:5174/#/docs) includes an allocation diagram, interactive payment routes, a curve read from a real Meteora account and a fee calculator.

- The [launch studio](http://127.0.0.1:5174/#/mainnet) previews token artwork, optional website and first buy. Select a trading fee between 0.25% and 3% in 0.01% increments. Each active fee configuration fixes the bonding-curve rate and programs the initial DAMM v2 rate at graduation.
- The homepage shows a sortable selection from [all verified launches](http://127.0.0.1:5174/#/markets). Each listing includes token artwork, ticker, USD price, fully diluted market cap and 24-hour pool volume when available. For a Satfold launch the fully diluted cap is the unit price multiplied by the full one-billion supply. An unreported volume is shown separately from a measured zero.
- [Operator setup](http://127.0.0.1:5174/#/operator) lets a funded wallet simulate and activate a fee configuration with reviewed beneficiary addresses and creator share. Publish a reviewed catalog to make it available beyond the operator’s browser. [Operator guide](mainnet/meteora-operator.md)
- The [Bitcoin terminal](http://127.0.0.1:5174/#/terminal) reads the live tip, blocks, fees, mempool, transactions and inscriptions. Use `help` to see the commands, or `verify <inscription-id>` to check a Satfold registration.
- The [protocol ledger](http://127.0.0.1:5174/#/protocol) reports the verified launchpad share of DBC trading and launch fees. It keeps WBTC and SOL separate and exports exact values or bounds with pool and finalized slot.
- Artwork and metadata require a reachable public host. The studio supports a [local IPFS node](docs/artwork-node.md), Pinata or public HTTPS metadata. The user explicitly publishes artwork and the studio checks the published bytes before signing.

## Buying and pricing

The SPL token trades against canonical WBTC on Meteora. On a verified market, **Receive on Solana** builds a SOL purchase or sale with the conversion and pool trade in one wallet-approved transaction. The separate creator first buy converts SOL into WBTC, verifies the receipt and spends the received amount in the issuance transaction. An optional Bitcoin-funded Solana route depends on a verified provider quote.

**Receive on Bitcoin** uses a distinct inventory committed by a v3 launch. The buyer reviews an exact BTC payment, quantity from the same Meteora quote, miner fee and receiving output. The inventory owner countersigns. One Bitcoin transaction pays the seller and transfers the units. Satfold interprets these token outputs. Protect the 1,000-satoshi carrier and retain the fill file. The inventory owner must be available to countersign each fill. Local buyers and sellers can use separate wallet profiles on Vite. Operators can set `SATFOLD_PUBLIC_ORIGIN` and run the shared directory and Bitcoin order book for users on different devices. [HTTPS shared service setup](docs/shared-service.md)

Native Bitcoin settlement uses WBTC as the price reference, with one WBTC base unit treated as one BTC satoshi. Conversion rates, WBTC basis, fees, price impact and confirmation times affect effective prices. Bitcoin fills leave the Meteora reserves unchanged. There is no automatic redemption between the two allocations. [Interactive supply, price and transaction guide](http://127.0.0.1:5174/#/docs/how-it-works)

## Mainnet readiness

Run `npm run mainnet:preflight` while Vite is serving. A launch operator must activate and publish a funded Meteora fee configuration with the intended beneficiary addresses. A native-enabled coin also needs its own confirmed Bitcoin inventory anchor, signed issuance and confirmed registration. Successful simulation and regtest replay are separate from a funded release. [Operator setup](http://127.0.0.1:5174/#/operator) · [Bitcoin inventory setup](public/inventory-setup.md)

The preflight checks network and release configuration. Run `npm audit --omit=dev` to check current production dependency advisories. The lockfile pins the TOML parser used by Anchor and the JSON-RPC client used by Solana web3.js. The local `vendor/bigint-buffer-js` package contains the Apache-licensed JavaScript implementation from bigint-buffer 1.1.5. Both client and server use that implementation for integer conversion. The native Bitcoin settlement protocol has been exercised on regtest and has yet to undergo an independent audit.

## Proof of a launch

Open a verified coin and select **View on Bitcoin** to inspect its inscription. Its registration identifies the Solana mint and Meteora pool, tying the Bitcoin opening allocation and the tradable Solana tokens to one launch. The external example market has its own onchain identity and sits outside the launch count.

New launches include the launch owner’s ML-DSA-44 authorization over the canonical manifest digest, Solana transaction signature and digest of the fully signed issuance transaction. A confirmed Bitcoin reveal carries the public registration. The mainnet verifier checks Bitcoin inclusion and witness data, the finalized Solana transaction, exact mint and vault, fee configuration and signature. The independent signature check authenticates these launch bytes. Bitcoin consensus, Solana wallet security and routine swaps retain their native security assumptions. Historical genesis receipts can still be read under their original rules. [Verification rules](docs/mainnet-profile.md)

The [signature lab](http://127.0.0.1:5174/#/quantum) verifies a regtest Bitcoin inscription containing a signed registration for an offline Solana issuance fixture. The public vector contains the real reveal and commit, headers, block, signed transaction bytes and ML-DSA proof. It is labelled with its test scope. For a live launch supply its inscription ID to the [mainnet verifier](http://127.0.0.1:5174/#/mainnet-proof).

Once both Bitcoin transactions are known, the creator can also sign the exact commit and reveal in a [detached Bitcoin receipt](http://127.0.0.1:5174/#/bitcoin-receipt). This optional public file includes the witnesses and two additional owner authorizations. Its signatures can be checked offline. Comparing with live Bitcoin and Solana data establishes which mainnet launch those bytes belong to.

## Reproduce the checks

```sh
npm run build
npm test
npm run mainnet:smoke
npm run verify -- bitcoin-allocation public/evidence/bitcoin-allocation-settlement.json
npm run verify -- genesis-vector public/evidence/satfold-genesis-vector.json
python3 scripts/source-snapshot.py
```

The smoke command uses the simulation RPC. It checks creation of a mainnet configuration and WBTC pool, verifies the 500M SPL balance and checks revocation of both authorities. For another rate supply a funded public address for simulation and the fee in basis points, for example `npm run mainnet:smoke -- YOUR_PUBLIC_ADDRESS 137`. A public launch receipt requires separate wallet-authorized Solana and Bitcoin transactions.

The [Satfold repository](https://github.com/andredco/satfold) includes the standard, verifier, launchpad and transaction evidence. The source snapshot command generates a [downloadable archive](http://127.0.0.1:5174/downloads/satfold-source.zip) from an explicit manifest. The project uses the [MIT license](LICENSE). The bundled typeface, National Park, uses the [SIL Open Font License](public/licenses/fonts/national-park-OFL.txt).
