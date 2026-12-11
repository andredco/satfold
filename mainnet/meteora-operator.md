# Activating mainnet trading fees

For funding amounts and the first issuance, use the [first mainnet launch runbook](../docs/first-mainnet-launch.md). Run `npm run mainnet:operator` and open the [private workspace](http://127.0.0.1:5175/satfold-operator). The main app can stay at port 5174. The public app and production bundle exclude the workspace. Use the same localhost origin when launching and verifying. Connect a Solana wallet holding mainnet SOL. The operator enters two public addresses, the trading fee, pool creation fee, creator share, WBTC graduation threshold and percentage supplied to graduated liquidity. **Fill example economics** populates editable numbers. The example has no preselected fee beneficiaries and grants no approval. The production preset fixes 500M units on each chain, six decimals and the issuer-listed WBTC quote.

1. Simulate the configuration. Review the total wallet debit including rent, network fee, recipient addresses, graduation terms and the unsigned transaction. The generated configuration key signs only this configuration.
2. Approve the displayed terms and sign in the wallet. The browser saves the exact signed bytes before displaying **Submit to mainnet**. Click Submit when ready to pay. Following an RPC timeout, check finality and retry the original bytes while the blockhash remains valid. Leave the signing browser storage intact.
3. Check finality. The client checks the signatures, rebuilds the DBC instruction from the approved policy, verifies a successful finalized signature, and compares the rent-funded configuration account to the reviewed SHA-256 and recipients. **Activate on localhost** adds that fee tier to the catalog in this browser. A launch rechecks the account hash, supply, fee schedule and graduated fee against the chosen tier. Repeat setup to offer additional fees. Each fee requires a separate rent-funded configuration, reusable by subsequent creators.
4. On a new localhost browser or profile, open **Recover a finalized configuration** and choose the saved signed receipt. Verify the recipients and economic terms, then click **Activate recovered terms on localhost**. Recovery checks finalized creation history and never submits a transaction.
5. To publish the catalog for other users, download the verified release catalog and review its entries. Each pin contains `config`, `configHash`, `cap`, `solanaAllocation`, `decimals` and `feeBps`. Export the approved array as the default export of [release-template.mjs](./release-template.mjs) and build the app. The release catalog takes precedence over a browser's local approvals. Previously activated single pins without a fee can still verify existing genesis records. Reimport their finalized receipts to qualify an eligible fee for new launches.
6. For later releases, run the operator in a local checkout whose `release-template.mjs` exports `null`. Merge the newly activated pins into the existing release array before rebuilding. Keeping previous entries allows earlier launches to keep verifying.

The first token launch requires a separate wallet-funded transaction. A Bitcoin-side genesis also requires the creator to complete and pay for its inscription, and the verifier to observe the required confirmations.

## Creator fee selection

Each creator selects one of the operator's activated fixed rates from 25 to 300 basis points in whole-basis-point increments. One basis point equals 0.01%. The configuration sets the DBC swap fee and the initial DAMM v2 swap fee at graduation. Every tier uses customizable DAMM v2 migration to commit the exact graduated fee, disable graduated dynamic fees and collect in WBTC. Historical configurations using a standard DAMM migration code can verify existing registrations. New tokens require a certified fee tier. The decoded configuration must disable dynamic and scheduled fees. The launch memo commits to the exact configuration address and account hash. The Bitcoin genesis includes that same commitment.

After graduation, the token view rereads the current DAMM v2 fee account. Meteora grants authorized operators the ability to change graduated pool fees. [DAMM v2 operator instructions](https://docs.meteora.ag/developer-guides/damm-v2/program/instructions)

During the curve phase, Meteora takes its own protocol share of trading fees. The approved creator percentage allocates a portion of the remaining trading fees to the creator. The approved partner fee claimer can claim the rest. The operator approves the LP ownership policy for graduated liquidity independently. See [Meteora launch configurations](https://docs.meteora.ag/core-products/dbc/launch-configurations).

## Reproduce the mainnet acceptance simulation

Run `node mainnet/simulate-product.mjs` to execute configuration creation, mint/pool initialization and the Bitcoin genesis memo in one unsigned Solana RPC simulation. The [recorded acceptance run](../public/evidence/launch-mainnet-simulation.json) used the maximum 3% fee. A [second mainnet run](../public/evidence/launch-mainnet-minimum-fee.json) checked the minimum 0.25% fee. Both runs decoded the SPL and WBTC mint accounts and the resulting DBC vault, checked the 500M SPL issuance, checked that mint and freeze authorities were absent, and verified both configured rates. No wallet signs and the script has no send method. A Solana simulation leaves no persistent account or transaction signature. Bitcoin registration requires its own funded inscription.

The optional parameters are a public mainnet payer address with sufficient SOL in the simulated account, followed by the fee in basis points. The default is a public stand-in and example economic terms. The estimated debit covers setup and issuance together. The normal user flow activates the configuration once, then pays separate launch costs per token.

The [SOL creator-purchase run](../public/evidence/creator-sol-first-buy-simulation.json) simulates two independent mainnet transactions. Run `node mainnet/simulate-product.mjs C6SFzGW5qWHdZXf6YQ7YuaBqnKo3pLEFKWm2D6vHTwGA 300 0.001` to retry it. The first transaction converts 0.001 SOL to canonical WBTC. The second creates a configuration and a fresh token, and executes a creator swap using the first simulation’s observed WBTC amount from the public payer’s preexisting balance. It checks the buyer’s actual WBTC debit, token credit, minimum output and total mint supply. The RPC discards both simulations.

## CLI inspection and simulation

Run `npm run mainnet:prepare-config -- parameters.json` to build an unsigned Solana mainnet configuration transaction and ask the RPC to simulate it. All addresses in the input are public keys. Use a fresh configuration signer and a separate payer. The output identifies both required signers and the last valid block height. The command has no send or sign operation. An unfunded payer produces a failed simulation.

The input has the following fields.

| Field | Value |
| --- | --- |
| `payer`, `config` | Payer and new config signer addresses |
| `feeClaimer`, `leftoverReceiver` | Reviewed recipients for fees and any leftover Solana inventory |
| `cap`, `solanaAllocation` | Exactly `1000000000000000` and `500000000000000` base units at six decimals. Bitcoin receives the remaining 500 million whole tokens. |
| `curve` | Meteora SDK `BuildCurveParams`, including token, fees, migration, LP ownership and locks, vesting, activation type, migration percentage and quote threshold |
| `rpcUrl` | Optional HTTPS Solana mainnet RPC |

The Solana mint must be classic SPL with immutable authority settings. Use WBTC's eight decimals for the quote mint. The builder checks that both fixed DBC supply values equal the authorized Solana allocation. A synthetic configuration for exercising the SDK appears in [the tests](./meteora.test.mjs). Meteora documents the upstream input types in its [SDK guide](https://github.com/MeteoraAg/dynamic-bonding-curve-sdk/blob/main/packages/dynamic-bonding-curve/docs.md#buildcurve).

After a separately authorized deployment finalizes, run `npm run mainnet:inspect-config -- CONFIG_PUBLIC_KEY`. Compare the on-chain settings, beneficiaries and account digest to the approved deployment. To enable the public creator route, publish the reviewed catalog entry as described above. The builder rechecks the account digest and fixed-supply constraints before each launch.

To simulate a draft launch, run `npm run mainnet:simulate-launch -- launch.json`. Supply `template` with those six fields and `launch` with the same numeric `feeBps`, `creator`, a fresh `mint` signer public key, `name`, `symbol`, and the public ML-DSA `owner` from the Bitcoin-side owner backup. An optional `metadataUri` holds token metadata. For an optional first buy, set `firstBuyWbtc` to a decimal string with at most eight fractional digits and specify `slippageBps` or a positive `minimumBaseOut` in integer base units. This command returns the simulated receipt and commitment without submitting a transaction. A real creator subsequently signs through the launchpad only after its template is activated.
