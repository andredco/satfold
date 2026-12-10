# Kilnmark 0.1

Kilnmark is an experimental fungible token protocol with a capped Solana SPL allocation and an inscription ledger on Bitcoin. A holder settles units from Solana to Bitcoin through a finalized burn and a Bitcoin inscription. Further transfers of those settled units require the owner's ML-DSA-44 signature. A third party may pay the Bitcoin inscription fee. The launchpad has no signing role in a holder's transfers.

## Network and asset identity

An asset is identified by the tuple of Bitcoin genesis block hash, Solana genesis hash, and SPL mint address. Its cap, denomination, launch allocations, and initial Bitcoin-side key are fixed at registration. A Bitcoin reveal's transaction ID plus `i0` identifies the individual registration or movement inscription. A symbol is display metadata and can recur.

Version 0.1 recognizes only the original SPL Token Program. Its program ID is `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`. The required memo program is `MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`.

## Encoding

Each record is a UTF-8 JSON object with `protocol` equal to `kilnmark/0.1` and exactly the fields below. The entire inscription body can use up to 16,384 bytes. It is the single inscription in its reveal, with content type `application/json` and no content encoding. Version 0.1 follows ECMAScript JSON object decoding, including its last-member handling of repeated keys. Producers emit each field once.

Quantities and nonces are canonical decimal strings within unsigned 64-bit range: zero is `"0"`; positive values have no leading zero. All supply arithmetic uses integer base units. `decimals` is a JSON integer from 0 through 9. Solana addresses and transaction IDs are base58. The Bitcoin genesis hash is lowercase 32-byte display-order hex. Keys are canonical DER SubjectPublicKeyInfo for ML-DSA-44, encoded as padded standard base64. The recipient fingerprint is lowercase hex SHA-256 over the DER bytes.

For signing or hashing, serialize the specified fields as a JSON object with keys in increasing code-unit order, ECMAScript JSON string escaping, and no insignificant whitespace, then encode as UTF-8. All allowed object field names are ASCII. The reference function is `canonical` in [index.mjs](index.mjs).

| Operation | Fields in addition to protocol and op |
| --- | --- |
| `genesis` | bitcoinGenesis, solanaGenesis, mint, name, symbol, decimals, cap, solanaAllocation, owner, launchTx |
| `claim` | mint, owner, burnTx |
| `transfer` | bitcoinGenesis, solanaGenesis, mint, owner, to, amount, nonce, signature |

## Genesis

The launcher constructs the genesis object with `launchTx` omitted, hashes its canonical serialization with SHA-256, and writes the lowercase hex digest into the Solana mint transaction's only top-level memo.

```text
kilnmark/0.1 genesis <digest>
```

That successful transaction must create a fresh 82-byte account owned by the original SPL Token Program, initialize this mint with the specified decimals and no freeze authority, issue exactly the specified allocation in one checked mint instruction, and revoke mint authority with `SetAuthority(MintTokens, None)`. The verifier also checks inner token instructions for additional issuance and burns. `solanaAllocation` must be positive and at most `cap`. The genesis owner receives `cap − solanaAllocation` Bitcoin-side units.

The launcher puts the finalized transaction's signature in `launchTx` and inscribes the complete object on Bitcoin. A verifier verifies the key, fields, digest, transaction, and uniqueness of the mint, then opens the ledger. The first valid registration for that mint in the named network pair takes effect. Names are nonempty trimmed strings of at most 64 UTF-8 bytes with no ASCII control characters. Symbols contain one to twelve uppercase ASCII letters or digits.

## Settle to Bitcoin

A successful, finalized Solana transaction must include exactly one top-level SPL `BurnChecked` for this mint and one matching top-level memo. The validator rejects any additional token burns, including inner instructions. The transaction commits the recipient fingerprint, mint, and amount. Supply decrease must be positive and match the mint's denomination.

```text
kilnmark/0.1 claim <mint> <lowercase recipient fingerprint>
```

Anyone can inscribe a claim with the same recipient public key and Solana signature. A verifier independently fetches the finalized transaction, verifies the fingerprint and burn parameters, checks the claim has never been credited, and credits the burned amount. Republishing a claim cannot redirect or duplicate it. A burn alone does not credit a Bitcoin balance. A holder should construct a valid recipient-bound burn before signing; ordinary SPL burns are permanent and may lack a redeemable memo.

There is no reverse operation in this version. Exposure while held in an ordinary SPL account follows that account's own authorization. The one-way transition requires a Solana burn and consumes Bitcoin block space.

## Transfer settled units

The Bitcoin-side owner signs the canonical serialization of the transfer object with only `signature` omitted. The ML-DSA-44 signing mode is pure with empty context. The protocol and network IDs inside the signed message bind that signature to this version, mint, and network pair. Add the 2,420-byte signature in standard padded base64 and inscribe the full JSON. `amount` must be positive. Each owner's first transfer uses nonce zero. The verifier accepts exactly the next nonce, verifies the signature and available funds, then debits and credits atomically. Failed transfers leave balances and nonces unchanged.

You can generate independent keys and sign an intent with Node 26 or later. Public key files contain base64 text. The private key file is PKCS#8 PEM.

```sh
node protocol/cli.mjs keygen --private owner.pem --public owner.pub
node protocol/cli.mjs sign-transfer --intent unsigned-transfer.json --key owner.pem > transfer.json
```

The output can be carried by an ordinary Ordinals inscription with MIME type `application/json`. Wallet seed material and private keys do not belong in event records. Ownership attaches to the post-quantum key in the Kilnmark ledger. Spending the Bitcoin output that carried an inscription does not transfer its Kilnmark balance.

## Replay and evidence

Replay operations in increasing Bitcoin block height and transaction order within each block, using the active Bitcoin chain selected by an independent Bitcoin Core node. One valid operation per reveal keeps the order unambiguous. Reject invalid operations and apply each successful operation exactly once. A verifier may discard its state and replay the canonical chain after a reorganization. The reference scanner starts at height zero, requires six Bitcoin confirmations by default, and checks that its chosen tip remained on the active chain at completion. It does not persist a state database.

For referenced Solana transactions, fetch `getTransaction` with finalized commitment from the specified genesis network. Both chain histories must be available. The reference scanner reads the Solana node's parsed execution results, including inner instructions. It relies on that node for finality and accurate execution metadata. The scanner pins the Solana finalized slot at the start of replay. A full-history Solana node reports a missing transaction or a transaction after that slot as outside this snapshot; an unrelated reference cannot block the ledger. On a pruned Solana node, missing historical evidence makes the result incomplete. The scanner returns exit code 2 and withholds asset summaries in that case. A later replay can accept newly finalized transactions. The accepted set is relative to the Bitcoin tip and the pinned Solana slot. Fork resolution and cross-chain finality are not self-contained in a receipt.

```sh
node protocol/cli.mjs scan \
  --bitcoin-rpc http://127.0.0.1:29392 \
  --bitcoin-cookie /path/to/core/regtest/.cookie \
  --solana-rpc http://127.0.0.1:29510 \
  --ord /path/to/ord --mint MINT_ADDRESS
```

For a published fixture, `node protocol/cli.mjs replay public/evidence/replay.json` checks the supplied event order, transaction bindings, signatures, and balance arithmetic. Independent node replay additionally checks Bitcoin discovery, canonical history, confirmation depth, and finalized Solana records. Raw serialized transactions, blocks, and network labels in the evidence directory support inspection independently of the launchpad.

The accounting identity is `Bitcoin balances + (original Solana allocation − credited burns) = cap`. The second term includes burns awaiting settlement and permanently unclaimed burns. Read the active SPL mint supply separately when comparing against actually circulating units. The example journey claims every burn, so its remaining allocation agrees with the observed SPL supply.

## Scope

Version 0.1 is implemented and exercised on Bitcoin regtest with a local Solana validator. Bitcoin nodes validate their consensus rules and order inscription data. Kilnmark verifiers enforce token semantics and ML-DSA authorization. The post-quantum claim applies to settled token transfer signatures and assumes key secrecy, a correct implementation, secure signature parameters, and the selected chain histories. The launchpad and ledger have not undergone an independent security audit.

[Ordinal Theory Handbook](https://docs.ordinals.com/inscriptions.html) · [Solana finalized transaction RPC](https://solana.com/docs/rpc/http/gettransaction) · [NIST FIPS 204](https://csrc.nist.gov/pubs/fips/204/final)
