# Shared launch directory and Bitcoin order book

Set `SATFOLD_PUBLIC_ORIGIN` to the exact HTTPS origin you control when building the frontend and starting the API. This example uses a reserved domain. Publish finalized fee-tier pins in `mainnet/release-template.mjs` first.

```sh
export SATFOLD_PUBLIC_ORIGIN=https://launch.example.org
npm run build
npm run mainnet:shared-api
```

Serve `dist/` from that origin. The API binds to `127.0.0.1:4175` and keeps its SQLite files in `.kilnmark/public-mainnet/`. Use `SATFOLD_SHARED_PORT` and `SATFOLD_PUBLIC_DATA` to choose another private port or persistent data volume. Run one API process per volume and back it up. Stop the process before copying its database files, or take a consistent SQLite backup.

For example, this Caddy configuration serves the built site and forwards the four shared routes. Replace the hostname and absolute build path.

```caddyfile
launch.example.org {
    @shared path /api/mainnet/shared-status /api/mainnet/launches /api/mainnet/launches/query /api/mainnet/bitcoin-orders
    handle @shared {
        reverse_proxy 127.0.0.1:4175 {
            header_up Host launch.example.org
            header_up X-Forwarded-Proto https
        }
    }
    @private path /api/* /evidence/local/*
    handle @private {
        respond 404
    }
    handle {
        root * /srv/satfold/dist
        file_server
    }
}
```

The proxy must enforce the configured virtual host, terminate TLS, replace the upstream `Host` and `X-Forwarded-Proto` headers, and preserve the browser's original `Origin`. Keep the API listener on loopback. Only the shared service should sit behind this proxy. The Vite development server, issuer, operator configuration and artwork publisher have local-only workflows. Creators on the public site can supply hosted metadata.

The shared server checks published configuration bytes and fee tiers against finalized Solana accounts at startup and every five minutes. When activation or verification is missing, it returns HTTP 503. Public registration verifies the confirmed Bitcoin and Solana receipts under the release pin. Only admitted v3 native launches receive an order book. Clients independently replay the chain records before signing. Keep the parties' exported fill receipts for recovery.

Run the read-only checks against the same origin. Add `--inscription <txid>i0` to verify a specific launch.

```sh
npm run mainnet:preflight -- --origin https://launch.example.org
```
