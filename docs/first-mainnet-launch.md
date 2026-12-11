# First Satfold mainnet launch

Fund wallets you control. The Solana addresses in the example simulations are public stand-ins. The site does not have a deposit address for launch fees.

## Budget for one tier and one coin

The December 11, 2026 estimate used an unsigned Solana mainnet simulation at slot 480017408, zero pool creation surcharge and no creator purchase. Bitcoin used mempool.space’s 3 sat/vB one-hour estimate and the measured sizes of the signed v3 Bitcoin regtest transactions. The Bitcoin transactions in this table were modeled against those sizes.

| Who pays | Purpose | Estimated wallet debit |
| --- | --- | ---: |
| Launchpad operator’s Solana wallet | Create one reusable fee tier | 0.003038200 SOL |
| Creator’s Solana wallet | Create mint, metadata and WBTC market | 0.015373725 SOL |
| Creator’s Bitcoin Core funding wallet | Create the 1,000-sat inventory output and pay the anchor fee | 1,552 sats |
| Creator’s funded ord wallet | Commit and reveal the registration, including 10,000 sats of inscription postage | 15,499 sats |

If one person handles both roles, **0.03 SOL and 30,000 sats (0.0003 BTC)** provide headroom over this example. One possible split is 5,000 confirmed sats for the Bitcoin anchor and 25,000 confirmed sats in the ord wallet. Keep the Bitcoin inventory controller available to countersign sales. The two postage amounts remain in outputs you control. The estimated Bitcoin miner fees total 6,051 sats. Sending money into the wallets, a different input count or fee rate, changed registration size and an optional creator purchase can change the amount needed.

Each additional fee tier requires another configuration. Later creators reuse a published tier and pay only their own issuance and Bitcoin costs. A creator purchase adds the chosen SOL amount and can add account rent, conversion costs and network fees. A launch with no creator purchase needs no upfront WBTC. Graduation uses WBTC accumulated from trades.

Refresh the estimate before signing. The command prices separate Solana configuration and issuance messages, using account costs observed in the combined unsigned simulation. It reads the Bitcoin rate and transaction sizes. It never signs or broadcasts.

```sh
npm ci
npm run --silent mainnet:funding
```

Use `-- --fee-rate 5` to model a chosen Bitcoin fee rate or `-- --sol-payer YOUR_PUBLIC_KEY` to run the unsigned simulation with a particular funded Solana public address. Wallet review and the ord dry run provide the amounts for the actual transactions. [Bitcoin fee estimates](https://mempool.space/api/v1/fees/recommended) · [Solana fees](https://solana.com/docs/core/fees)

## Prepare before paying

1. Have a wallet that can sign Solana mainnet transactions, a funded Bitcoin Core wallet, a Bitcoin inventory controller with a P2WPKH or P2TR address, and an ord wallet with plain confirmed BTC. The Bitcoin controller must be able to sign PSBTs. Keep ordinary wallet payments separate from its inventory output. Verify your Bitcoin Core mainnet node and ord server are synced before scheduling the launch. `bitcoin-cli -chain=main getblockchaininfo` should show `chain` equal to `main` and `initialblockdownload` equal to `false`. Confirm ord can see the wallet’s cardinal balance with `ord --chain mainnet wallet balance`. A new node or ord index can take longer than the launch window. [ord wallet setup](https://docs.ordinals.com/guides/wallet.html)
2. Choose the fee claimer and leftover-token receiver addresses, the rates to offer (0.25% to 3%), the creator share of trading fees, the pool creation fee, the WBTC graduation threshold and the percentage allocated at migration. The platform operator approves these settings. Have the signer verify both destinations. [Fee policy](../mainnet/meteora-operator.md)
3. Choose an HTTPS hostname, a server and persistent storage for the shared directory and Bitcoin order book. Arrange a publicly reachable metadata URI and artwork for the first coin.

## Activate the first fee tier

1. Follow the [private operator guide](../mainnet/meteora-operator.md) to open the local console. Review the simulated policy, both beneficiaries, amount and account digest. Sign with the funded operator wallet. Submit once, wait for finality and activate the verified configuration. Keep the signed receipt for recovery.
2. Publish the reviewed fee catalog as the default export of `mainnet/release-template.mjs`. When adding tiers later, retain the previously published entries. The verifier reads finalized on-chain configuration bytes before enabling issuance.
3. Set `SATFOLD_PUBLIC_ORIGIN` to the actual public HTTPS origin for **both** the frontend build and the shared API process. Serve the new `dist/` there and start the shared API behind the same-origin TLS proxy with durable storage. Check the live origin before directing creators to it. [Public hosting and proxy setup](shared-service.md)

```sh
npm run mainnet:preflight -- --origin "$SATFOLD_PUBLIC_ORIGIN"
```

## Launch and verify the first native Bitcoin coin

1. On the published site choose an active fee, set the token details and reserve the mint in native Bitcoin mode. Save the mint recovery material privately. Prepare the BTC inventory anchor for that exact mint and your controller. Review its unsigned PSBT before signing and broadcasting. Protect output zero against automatic coin selection. Wait for **six confirmations** and verify the checkpoint in the studio. [Inventory procedure](inventory-setup.md)
2. Save the ML-DSA ownership key privately. Review the exact Solana mint, pool, fee and Bitcoin outpoint. Sign the issuance with the creator wallet. A creator purchase adds a separate SOL-to-WBTC wallet approval. Keep the signed receipt and wait for Solana finality.
3. Use the exact genesis JSON and filename from the studio in the funded ord wallet. Check the SHA-256 shown in the studio, the wallet’s dry-run debit, miner fee and 10,000-sat postage. Approve publication once. Keep the inscription ID returned by ord. After **six confirmations of the reveal**, verify the ID on the public site and confirm the coin appears in Markets. The reveal follows the inventory checkpoint, so these two six-confirmation waits happen in sequence.
4. Run the final check with the actual public HTTPS origin and inscription ID. It verifies the Bitcoin and Solana receipts, owner signature, inventory commitment and admission of the mint to the live Bitcoin order book.

```sh
npm run mainnet:preflight -- --origin "$SATFOLD_PUBLIC_ORIGIN" --inscription "$INSCRIPTION_ID" --require-native-launch --require-public
```

The inventory holder must be available to countersign Bitcoin sales. To test a paid native fill, use a separate buyer wallet and review its BTC debit, output, network fee and current Meteora reference quote. Preserve the fill receipt and reserve the token output. A Bitcoin regtest purchase and resale can be replayed before committing funds. The native settlement protocol awaits independent security review.
