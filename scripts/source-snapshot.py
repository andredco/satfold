"""Package the reviewed, public Satfold source with Python's standard library."""
import hashlib
import os
import stat
import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent.parent

# This is an explicit release manifest. A new file is published only after review.
FILES = {
    ".": ".gitignore LICENSE README.md package-lock.json package.json vite.config.mjs",
    "client": """
        buffer.mjs crypto-browser.mjs publish.mjs quantum-proof.test.mjs settle.mjs
        signet.mjs verify.mjs verify.test.mjs
    """,
    "demo": """
        README.md anchor-devnet.mjs chains.mjs check-anchor.mjs check-evidence.mjs
        first-firing.json issue.mjs launch-fixture.mjs local.mjs package-lock.json package.json
        public-publisher.test.mjs settle.test.mjs signet.test.mjs
    """,
    "docs": "inventory-setup.md first-mainnet-launch.md artwork-node.md mainnet-profile.md shared-service.md",
    "mainnet": """
        OperatorPanel.jsx operator-entry.jsx accounting.mjs accounting.test.mjs activation.mjs activation.test.mjs
        bitcoin-allocation.mjs bitcoin-allocation.test.mjs bitcoin-checkout.mjs bitcoin-checkout.test.mjs bitcoin-payment.mjs
        creator-first-buy.mjs creator-first-buy.test.mjs launch-inventory.mjs launch-inventory.test.mjs launch-preflight.test.mjs
        release-pin.mjs shared-service.test.mjs native-trade.mjs simulate-native-trade.mjs sol-conversion.mjs sol-conversion.test.mjs trade-venue.mjs wallet-session.test.mjs
        artwork-node.test.mjs bitcoin.mjs bitcoin.test.mjs bitcoin-owner-receipt.mjs bitcoin-terminal-commands.mjs bitcoin-terminal.test.mjs buy-routes.mjs buy-routes.test.mjs
        configuration.mjs issuer.mjs issuer.test.mjs launch-attestation.mjs launch-attestation.test.mjs launch-market-data.mjs launch-market-data.test.mjs launch-vector.mjs pool-trade.mjs pool-trade.test.mjs market-history.mjs market-history.test.mjs
        meteora-operator.md meteora-operator.mjs meteora.mjs meteora.test.mjs operator-policy.mjs
        operator.css preset.mjs profile.mjs profile.test.mjs registry.mjs registry.test.mjs
        release-directory.json release-template.mjs simulate-product.mjs simulate-market.mjs satcap-curve.json template.mjs
        timestamp.mjs timestamp.test.mjs token-metadata.mjs token-metadata.test.mjs
        trading-fee.mjs trading-fee.test.mjs
    """,
    "protocol": "SPEC.md cli.mjs crypto.mjs index.mjs index.test.mjs",
    "public/evidence": """
        atomic-sol-buy-simulation.json atomic-sol-sell-simulation.json bitcoin-funding-quote.json bitcoin-allocation-settlement.json creator-sol-first-buy-simulation.json
        01-issue.json 02-genesis.json 03-transfer.json 04-burn.json 05-claim.json
        06-pq-transfer.json bitcoin-anchor.json config-simulation.json devnet-anchor.json
        launch-mainnet-simulation.json launch-mainnet-minimum-fee.json launch-mainnet-v3-simulation.json node-scan.json replay.json replay.json.ots summary.json
        verify-ml-dsa.mjs satfold-genesis-vector.json market-swap-simulation.json
    """,
    "public/licenses/fonts": "geist-OFL.txt",
    "scripts": "launch-funding.mjs bitcoin-allocation-vector.mjs launch-preflight.mjs prepare-inventory.mjs artwork-node.mjs genesis-vector.mjs install-artwork-node.sh source-snapshot.py",
    "server": "shared-api.mjs shared-origin.mjs bitcoin-orders.mjs app.mjs artwork-node.mjs launch-directory.mjs token-media.mjs",
    "vendor/bigint-buffer-js": "LICENSE index.cjs index.d.ts package.json",
    "web": """
        bitcoin-market.css bitcoin-market.jsx bitcoin-payment.jsx creator-first-buy.mjs how-it-works.jsx inventory-mint.mjs
        launch-inventory.jsx trade-controls.jsx wallet-connect.css wallet-connect.jsx wallet-session.mjs
        allocation-merge.jsx bitcoin-terminal.jsx bitcoin-terminal.css bitcoin-owner-receipt.jsx bitcoin-owner-receipt.css brand.mjs buy-routes.css buy-routes.jsx
        chain-supply.jsx chain-supply.css dashboard.jsx docs.jsx docs.css index.html launch-directory.css launch-draft.mjs launch-registry.jsx launch-studio.css
        launch-studio.jsx mainnet-inscribe.mjs mainnet-issuer.mjs mainnet-workspace.jsx mainnet.css
        markets.jsx proof-controls.jsx record-view.mjs record-view.css protocol-revenue.css protocol-revenue.jsx
        quantum-evidence.mjs quantum-proof.jsx quantum.css satfold.css
        shared-chart.jsx studio-artwork.jsx style.css template-status.mjs token-market.css
        token-market.jsx token-room.css workspace.css workspace.jsx
    """,
    "web/assets": "mark.svg",
    "web/assets/wallets": "phantom.svg solflare.svg metamask.svg unisat.png",
    "web/assets/chains": "bitcoin.svg solana.svg",
    "web/assets/fonts": "geist-latin-variable.woff2",
}


def checked_path(relative):
    path = ROOT / relative
    if path.resolve() != path:
        raise ValueError(f"Unexpected symlink or traversal at {relative}")
    return path


def main():
    output = checked_path(".release")
    output.mkdir(exist_ok=True)
    target = checked_path(".release/satfold-source.zip")
    files = sorted(Path(group) / name for group, names in FILES.items() for name in names.split())
    if len(files) != len(set(files)):
        raise ValueError("Duplicate file in the release manifest")
    with tempfile.NamedTemporaryFile(dir=output, delete=False) as temporary:
        tmp = Path(temporary.name)
    try:
        with ZipFile(tmp, "w") as archive:
            for relative in files:
                path = checked_path(relative)
                if not path.is_file():
                    raise ValueError(f"Missing source file at {relative}")
                member = ZipInfo("satfold/" + relative.as_posix())
                member.create_system = 3
                member.compress_type = ZIP_DEFLATED
                mode = 0o755 if relative.as_posix() == "scripts/install-artwork-node.sh" else 0o644
                member.external_attr = (stat.S_IFREG | mode) << 16
                archive.writestr(member, path.read_bytes(), compresslevel=9)
        with ZipFile(tmp) as archive:
            if archive.testzip() is not None:
                raise ValueError("Archive checksum failed")
        tmp.chmod(0o644)
        os.replace(tmp, target)
    finally:
        tmp.unlink(missing_ok=True)
    digest = hashlib.sha256(target.read_bytes()).hexdigest()
    print(f"{target.relative_to(ROOT)}: {len(files)} files, {target.stat().st_size} bytes, SHA-256 {digest}")


if __name__ == "__main__":
    main()
