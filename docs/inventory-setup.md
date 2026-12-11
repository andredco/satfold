# Enable Bitcoin inventory trading for a Satfold launch

This opt-in profile creates a native Bitcoin inventory for the 500,000,000 Bitcoin-side units. A separate Bitcoin transaction pays 1,000 sats of postage to the controller. Its second output commits the exact future Solana mint, Bitcoin network, inventory amount and controller script. The Bitcoin wallet that controls the first output controls the inventory. Keep this UTXO out of ordinary Bitcoin payments and wallet consolidation.

## Prepare the mint

1. In Launch, enter the token details and keep **Native Bitcoin trading** selected under **Bitcoin launch mode**. Select **Review launch**, then **Reserve token mint**.
2. Choose **Back up mint key** and store the exact private record in encrypted storage. Keep the **Draft recovery** record with it. On another browser, open **Launch recovery → Restore a draft record**, paste the draft, then restore the mint key.
3. Enter a mainnet Bitcoin SegWit v0 P2WPKH or Taproot P2TR receiving address you control. Open **Prepare anchor instructions** and save the public plan. Make sure the selected Solana fee preset is available before paying the Bitcoin funding fee.

## Fund the inventory with Bitcoin Core

Use a synced Bitcoin Core node, a loaded, funded wallet, Node.js 26+, the Satfold source and its installed dependencies. Run the command shown in your launch review with the actual mint and controller. Replace the funding wallet and sat/vB fee rate with your choices.

```sh
node scripts/prepare-inventory.mjs --mint YOUR_RESERVED_MINT --controller YOUR_BTC_ADDRESS --wallet FUNDING_WALLET --fee-rate SAT_PER_VBYTE > anchor-review.json
jq -er '.psbt' anchor-review.json | bitcoin-cli -chain=main -stdin decodepsbt
```

Check output 0 pays exactly 0.00001000 BTC to your controller, output 1 pays zero and contains the public plan's 32-byte commitment, and any change belongs to your funding wallet. Review the fee. Using your own wallet, approve signing only after checking those details. With a signing Bitcoin Core wallet, these commands produce a finalized transaction for inspection.

```sh
jq -er '.psbt' anchor-review.json | bitcoin-cli -chain=main -rpcwallet=FUNDING_WALLET -stdin walletprocesspsbt > signed-anchor.json
jq -er '.psbt' signed-anchor.json | bitcoin-cli -chain=main -stdin finalizepsbt > finalized-anchor.json
jq -ec 'select(.complete == true) | [.hex]' finalized-anchor.json | bitcoin-cli -chain=main -stdin testmempoolaccept
```

When the transaction passes policy and you intend to pay the displayed mainnet fee, broadcast the exact finalized transaction and save its transaction ID.

```sh
jq -er 'select(.complete == true) | .hex' finalized-anchor.json | bitcoin-cli -chain=main -stdin sendrawtransaction
```

Use dedicated controller funds or freeze the inventory output in the controller wallet. If the Bitcoin Core wallet owns the controller, its persistent coin lock is available once Core recognizes the output.

```sh
bitcoin-cli -chain=main -rpcwallet=CONTROLLER_WALLET lockunspent false '[{"txid":"YOUR_ANCHOR_TXID","vout":0}]' true
```

After six confirmations, paste the anchor transaction ID into **Verify Bitcoin inventory**. Satfold checks the active Bitcoin header chain, inclusion, the commitment and the unspent output. The wallet review shows the same mint, outpoint and sixth-block checkpoint before you sign the Solana transaction. Continue through the Bitcoin genesis inscription and its final verification. Changing the mint or controller requires a different anchor.

Native inventory uses Satfold's open UTXO accounting rules. An ordinary spend of the inventory can end its recognized sale lineage. Bitcoin miners enforce the Bitcoin spend, and Satfold verifies the token units and settlement. ML-DSA-44 authenticates the genesis manifest and exact signed Solana wire. Bitcoin controller spends use their Bitcoin keys.

[Bitcoin Core walletcreatefundedpsbt](https://bitcoincore.org/en/doc/32.0.0/rpc/wallet/walletcreatefundedpsbt/) · [Bitcoin Core walletprocesspsbt](https://bitcoincore.org/en/doc/32.0.0/rpc/wallet/walletprocesspsbt/) · [Bitcoin Core lockunspent](https://bitcoincore.org/en/doc/32.0.0/rpc/wallet/lockunspent/)
