# Satfold mainnet genesis

The `satfold/dbc-2` profile identifies an asset by its original Solana SPL mint. Its Bitcoin registration includes an ML-DSA-44 authorization from the owner of the Bitcoin-side allocation. Reinscribing the same authorization preserves the asset identifier and supply.

## Publication

1. Encode the flat genesis manifest with `JSON.stringify` over its lexicographically sorted keys. Use UTF-8, no byte order mark, no whitespace between fields and no trailing newline. Compute its SHA-256 in lowercase hex.
2. Initialize the WBTC-quoted Meteora pool with one top-level Solana memo containing the text `satfold/dbc-2 genesis <manifestDigest>`. The issuing wallet and fresh mint sign the transaction using native Solana signatures. A first buy can be included in the same transaction.
3. Hash the complete serialized, signed Solana transaction through SHA-256. Encode the following four UTF-8 lines with LF separators and no trailing LF. The first line is literal text. The remaining lines contain the lowercase manifest digest, the base58 first Solana signature and the lowercase signed-wire digest, respectively.

```text
satfold/dbc-2/authorize-genesis
<manifestDigest>
<launchTx>
<solanaWireDigest>
```

4. Sign these bytes with the manifest owner's ML-DSA-44 key using pure ML-DSA and an empty context. Add the three record fields `launchTx`, `solanaWireDigest` and `ownerSig` to the manifest. Sort all keys again and inscribe the canonical bytes as `application/json` in one Taproot Ordinals reveal at index zero. The reader accepts at most 8,192 body bytes. Standard inscription tools split the body into pushes of at most 520 bytes. The Bitcoin reveal and its block witness commitment bind the signature to its publication. [Ordinals inscription format](https://docs.ordinals.com/inscriptions.html) · [FIPS 204](https://csrc.nist.gov/pubs/fips/204/final)

The authorization covers the genesis terms and exact Solana issuance, including any first buy instructions in that transaction. Bitcoin spends, later swaps and Solana consensus retain their native authorization and finality rules. [Implementation](../mainnet/launch-attestation.mjs)

| Fields | Meaning |
| --- | --- |
| protocol, op | `satfold/dbc-2`, `genesis` |
| bitcoinGenesis, solanaGenesis | Bitcoin and Solana mainnet genesis identifiers |
| program, quoteMint | Meteora DBC program and issuer-listed Solana WBTC mint |
| mint, pool, config, creator | Solana public keys for the base mint, derived pool, DBC configuration and signing creator |
| configHash | Lowercase SHA-256 of the complete on-chain DBC configuration account bytes |
| name, symbol | The exact DBC initialization name and symbol |
| cap, solanaAllocation | Fixed global cap `1000000000000000` and Solana tranche `500000000000000`, written as decimal strings in base units |
| decimals | Exactly `6`, giving one million base units per token |
| owner | Canonical base64 DER SubjectPublicKeyInfo for the Bitcoin-side owner's ML-DSA-44 public key |
| launchTx | Base58 first signature of the finalized Solana launch transaction. Inscribed record only. |
| solanaWireDigest | Lowercase SHA-256 of the full signed Solana transaction bytes, including every signature. Inscribed record only. |
| ownerSig | Canonical standard base64 with padding, encoding the 2,420-byte ML-DSA-44 signature. Inscribed record only. |

The fixed global supply is one billion tokens. The Bitcoin owner receives 500 million tokens (500,000,000,000,000 base units) upon a valid genesis. The DBC base vault receives `solanaAllocation` units at mint time. Positions, fee arrangements, buys, sells and liquidity migrations can redistribute those units. Ordinary SPL burns can lower circulating supply. The verifier reports the genesis split and the observed SPL supply separately.

## Trading fees

The issuer selects an activated rate between 25 and 300 basis points (0.25%–3.00%). The DBC configuration sets that rate during bonding and sets the same initial fee when the pool graduates to DAMM v2. Both chains' genesis evidence identifies the fee through `config` and `configHash`. The reader compares the complete configuration hash and independently decodes both fee settings from the finalized Solana account. The DBC creator share determines which portion of eligible trading fees the creator receives. The pool's swap fee and the creator's share are separate settings. [Meteora launch configurations](https://docs.meteora.ag/core-products/dbc/launch-configurations)

## Wallet approval and recovery

An operator uses the localhost operator screen to set the recipients, curve fees and graduation terms, simulate the rent and network cost, sign the configuration and submit it to Solana. Finalized account bytes must match the simulated digest before the operator can activate the template on that localhost origin. A public release pins the reviewed address and digest for other users. [Operator guide](../mainnet/meteora-operator.md) Once that template is enabled, a creator connects their signing wallet, stores the unencrypted Bitcoin-side ownership key in private storage, and reviews the exact Solana transaction. The review includes the WBTC first-buy input, minimum token output, trading fee, pool fee, network fee and simulated net SOL debit including rent. The creator can inspect the exact unsigned transaction before signing. The mint signer and ML-DSA private key are generated locally.

A creator can enter a first buy in SOL. The studio checks curve capacity and available SOL for both transactions, then shows the conversion quote and a 0.5% slippage limit. The first wallet approval converts SOL to canonical WBTC. Its signed transaction is saved before submission. Once finalized, the studio reads the WBTC credit from the creator’s associated token account and reviews the launch transaction with the actual funding, up to the previously quoted amount. The second approval creates the mint, pool and creator purchase in one transaction. Additional WBTC stays in the wallet. Launch recovery can resume a signed conversion or launch after closing the page. Older WBTC-denominated drafts keep their original units.

Wallet approval signs the reviewed message, including the fresh mint signature. The app saves the signed wire transaction before submitting. Following an ambiguous RPC response the signing browser can inspect the signature and retry the same bytes while the blockhash remains valid. A downloaded signed recovery file can be inspected on another device. It can authorize submission of those signed bytes until expiry and should be kept private until finalization.

After finalized execution the app checks the DBC initialization against its original commitment, reports the wallet’s observed WBTC and project-token movements, and provides the canonical inscription JSON. The creator pays a Bitcoin mainnet miner fee in a Bitcoin wallet or inscription service and returns the resulting inscription ID to the verifier. A finalized Solana transaction alone has no Bitcoin inscription ID.

## Evidence

The verifier checks the Bitcoin transaction Merkle path and the block's proof of work. It requires six confirmations, corroboration of the active block hash from a second explorer, and a locally verified BIP141 coinbase witness commitment covering the reveal. The supported envelope must come from a Taproot spend. Active chain selection depends on the public services. Six confirmations are the reference application's acceptance threshold.

On Solana the verifier requests transaction history at finalized commitment and checks the cluster genesis, successful signature status and transaction slot. It decodes the DBC initializer, requires the official WBTC quote, derives the pool, vaults and authority PDAs, and checks the creator and fresh mint signed. The transaction's one memo must match the inscribed manifest. For v2, the verifier fetches both parsed execution and base64 wire data at finalized commitment. It matches the slot, signatures, account keys, signer flags, instruction programs and DBC instruction data across the two views, verifies every native Ed25519 signature, then checks the signed-wire digest against the ML-DSA authorization. For Solana v0 messages it resolves indexed addresses using the finalized RPC’s loaded-address metadata. The two RPC views are served by the chosen node. Parsed SPL inner instructions must show the fresh mint, exact issuance into the base vault and irreversible revocation of mint authority. The finalized mint must have no freeze authority.

The pinned DBC template must use the original SPL Token program, immutable token authority, fixed equal Solana supplies before and after DAMM v2 graduation, and the reviewed account digest. This specific pre/post equality removes DBC's migration burn allowance. The Solana RPC supplies execution metadata and finality; the verifier does not independently replay Solana consensus. The checks authenticate initial issuance. A receipt does not establish a current Bitcoin balance, a swap price, completed graduation or two-way settlement. A transfer ledger for this profile requires a separate implementation and history scan.

A matching record receives `verified-genesis` after its Bitcoin, Solana, configuration and directory eligibility checks pass. Missing network evidence or an unavailable approved configuration yields `incomplete`. Contradictory evidence yields `invalid`. A localhost activation identifies the trust scope as `localhost`. A published configuration identifies it as `release`.

## Optional Bitcoin transaction receipts

After both transactions reach six confirmations, the creator can sign a detachable receipt using the same saved genesis-owner PEM. The browser fetches the raw commit and reveal, checks their transaction inclusion, and verifies the BIP141 witness commitment for each SegWit transaction. It checks the reveal’s genesis body, input outpoint, Taproot control block, script path and commitment output. The optional file can be created by its owner after publication without changing the genesis record. It records the owner’s observation of those exact Bitcoin bytes. Bitcoin authorizes and confirms the underlying spends under its own rules.

The file format is `satfold/bitcoin-owner-receipt/1`. It carries `inscriptionId`, `commitHex`, `revealHex`, `commitSignature` and `revealSignature`. Each signature covers UTF-8 lines joined by one LF with no trailing LF, in the following order.

1. The format string and then the role, either `commit` or `reveal`.
2. Genesis manifest SHA-256, Solana first signature, signed Solana transaction SHA-256, and inscription ID.
3. Commit txid, wtxid and SHA-256 of the full serialized commit bytes.
4. Reveal txid, wtxid and SHA-256 of the full serialized reveal bytes.

All hashes use lowercase hex. Bitcoin txid/wtxid use conventional explorer byte order. Wire SHA-256 uses the digest bytes in their original order. Two independent 2,420-byte ML-DSA-44 signatures bind the roles and their relationship, including witness data. The ownership key stays with the signing browser. It contributes no private material to the receipt. Verifying the standalone file checks its signatures and transaction linkage. Matching both wires to Bitcoin mainnet adds network provenance. [Verifier and signer](../mainnet/bitcoin-owner-receipt.mjs)

## Historical compatibility

Solana slot **479850388** is the v2 directory-admission boundary. It is the slot of the first release acceptance simulation using the v2 memo. The directory accepts historical `kilnmark/dbc-1` issues finalized **before** this slot under the original rules. They have no owner-signature evidence. From this slot onward the directory requires v2 and its verified authorization. An otherwise valid v1 issue first finalized at or after the boundary remains inspectable as a `verified-legacy-record`. Its original bytes and receipts remain available. Eligibility uses Solana issuance time, so later Bitcoin confirmation of an earlier issuance preserves its original profile. Rewriting a v2 inscription as v1 changes the manifest hash and memo and fails the finalized Solana match. [Acceptance simulation](../public/evidence/launch-mainnet-simulation.json)

## Reproduce the example

The downloadable example contains an offline, signed Solana issuance built with the Meteora SDK and an actual Bitcoin Core regtest commit and reveal. The 5,952-byte inscription has six verified regtest confirmations and 10,000 sats of postage. The optional receipt contains owner signatures over the 205-byte commit and 6,247-byte reveal. At 1 sat/vB the wallet paid 1,787 regtest sats in total commit and reveal fees. Test keys and funds are disposable. [Download the vector](../public/evidence/satfold-genesis-vector.json)

```sh
npm ci
npm run verify -- genesis-vector public/evidence/satfold-genesis-vector.json
npm run verify -- bitcoin-receipt public/evidence/satfold-genesis-vector.json
node --test mainnet/launch-attestation.test.mjs
```

To generate another example, put Bitcoin Core and ord on your PATH or set `BITCOIND`, `BITCOIN_CLI` and `ORD`. The generator starts an isolated regtest node, checks the chain before mining, captures the public chain data, and discards its temporary wallets. Fresh signatures, transaction identifiers and block hashes will differ.

```sh
node scripts/genesis-vector.mjs ./satfold-regtest-example.json
```

## Upstream specifications

- [Meteora SPL pool initialization, token creation, mint and authority revocation](https://github.com/MeteoraAg/dynamic-bonding-curve/blob/4d8f638bca11ddd6e9a84bde3d8077abd4fbc127/programs/dynamic-bonding-curve/src/instructions/initialize_pool/ix_initialize_virtual_pool_with_spl_token.rs)
- [DBC supply calculations and migration burn allowance](https://github.com/MeteoraAg/dynamic-bonding-curve/blob/4d8f638bca11ddd6e9a84bde3d8077abd4fbc127/programs/dynamic-bonding-curve/src/state/config.rs#L1094-L1136)
- [Meteora launch configurations](https://docs.meteora.ag/core-products/dbc/launch-configurations)
- [WBTC issuer registry](https://www.wbtc.network/transparency)
- [Bitcoin witness commitment](https://bips.dev/141/#commitment-structure)

## Launch discovery

A token page uses `#/token/<genesis-inscription-id>`. Anyone with the receipt ID can open the page directly. The reader checks the Bitcoin reveal, finalized Solana issuance and its own active configuration before displaying a registered token.

The localhost directory is shared by Vite, Vite preview and the local application server. A creator's matching reveal is remembered in their browser while it gains confirmations. Successful verification or a registry refresh submits a confirmed candidate to the local service. That service independently checks the Bitcoin and Solana evidence and stores one receipt per mint and configuration in `.kilnmark/mainnet-launches/directory.sqlite3`. Browser requests can add a record only from the same loopback origin. Reloading the app preserves the directory.

The homepage includes registrations submitted to this host, candidate IDs saved in the current browser and receipt IDs packaged in [the release directory](../mainnet/release-directory.json). It rechecks the active chain evidence for each page, including entries received from the host. It groups identical genesis copies by mint, reports incomplete checks and omits failed registrations. Operators distributing a static build can add public genesis inscription IDs to the release directory alongside their published template. Tokens issued on other installations become discoverable here when someone verifies their receipt or the operator includes their ID in the release.

## Optional Bitcoin inventory in satfold/dbc-3

A creator can fund the 500,000,000 Bitcoin-side units before Solana issuance. The v3 manifest adds `bitcoinInventory` (the exact initial transaction's output 0) and `bitcoinInventoryCheckpoint` (the hash of its sixth confirmation block). The inventory transaction sends 1,000 sats to a supported owner script. Output 1 commits the future Solana mint, Bitcoin genesis hash, amount, controller and output position. The issuance memo binds both new fields, and the owner signs the manifest digest and final signed Solana wire using the v3 ML-DSA-44 domain. Existing v1 and v2 evidence retains its original meaning.

Verification reconstructs the inventory transaction, verifies its Bitcoin inclusion, checks the witness when present, verifies six linked proof-of-work headers, and corroborates the active blocks using two public Bitcoin services. Launch signing requires the initial outpoint to remain unspent. Historical genesis verification continues after the inventory has been traded. Each native Bitcoin fill requires its own settlement proof. Bitcoin wallets enforce control of the UTXO and Satfold clients interpret the token accounting. [Creator setup and Bitcoin Core signing guide](inventory-setup.md)
