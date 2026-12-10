# Token artwork on localhost

Choose an image in the launch studio to preview it. The image stays in the browser until you review the token and select **Publish to IPFS**. That action adds the image and metadata JSON to public IPFS. Anyone with a CID can retrieve and retain a copy while a provider is reachable. The browser reads both files back from the public gateway and compares the artwork bytes and token details before signing.

## Run the project node

The installer downloads the pinned Kubo v0.43.2 release for Apple silicon, Intel Macs, Linux ARM64 or Linux AMD64 and verifies its archive SHA-256. The binary, node identity and pinned files live under the ignored project directory `.kilnmark/artwork-kubo/`. [Official Kubo release](https://github.com/ipfs/kubo/releases/tag/v0.43.2)

```sh
sh scripts/install-artwork-node.sh
node scripts/artwork-node.mjs start
```

Keep the foreground process running. In a second terminal:

```sh
node scripts/artwork-node.mjs status
npm run dev
```

The launcher selects the project node after its RPC reports the expected peer identity. The API, gateway and swarm listeners bind to random loopback ports. The node opens outbound connections to IPFS peers with DHT client routing, with NAT port mapping and LAN discovery disabled. The localhost launchpad checks the selected identity on each upload request. The browser can also use an existing public HTTPS metadata URL.

Stop the node with Ctrl+C in its terminal, or:

```sh
node scripts/artwork-node.mjs stop
```

Restart with the same start command to keep the existing pins. The Kubo datastore has a 256 MB garbage-collection target. Satfold reserves headroom and rejects uploads as that target approaches. Garbage collection preserves pins. Public gateway retrieval depends on provider reachability, gateway capacity and propagation. Keep an independently hosted pin for launches that should remain available after this computer goes offline. [IPFS persistence](https://docs.ipfs.tech/concepts/persistence/)

## Operator-supplied services

The server checks `SATFOLD_PINATA_JWT`, then `SATFOLD_KUBO_API`, then the running project node selected above. The JWT stays on the server. Set `SATFOLD_KUBO_API` to an operator-managed loopback RPC origin, or `SATFOLD_IPFS_GATEWAY` to a public HTTPS gateway origin that supports cross-origin reads. The studio uses the gateway's `/ipfs/<CID>` URLs in the metadata. Restart Vite after changing server environment variables.
