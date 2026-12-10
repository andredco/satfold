#!/bin/sh
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
dir="$root/.kilnmark/artwork-kubo"
version=v0.43.2
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) platform=darwin-arm64; hash=62a0d2cdfdc831bb9e21b89d8d6c7cd1f3187ab42efc8a359482e7d9be75679a ;;
  Darwin-x86_64) platform=darwin-amd64; hash=134fd3c2923936ff0b725986a86123d7d735fc6847cfc0f9a14881207f03a169 ;;
  Linux-aarch64|Linux-arm64) platform=linux-arm64; hash=5a9115f2d2ce64c60c3a9d0743c3e47d723bcd9b0fff76af730eab0b49c0be62 ;;
  Linux-x86_64) platform=linux-amd64; hash=94b3199660350530438be8bebf51e1e995d0bfae57184294c2f35b9a128378ca ;;
  *) echo "Use the Kubo manual install for your platform. Leave the binary in $dir/bin/ipfs." >&2; exit 1 ;;
esac
umask 077
mkdir -p "$dir/bin"
temp=$(mktemp -d "$dir/.install.XXXXXXXX")
trap 'rm -rf "$temp"' EXIT
asset="kubo_${version}_${platform}.tar.gz"
curl --proto '=https' --proto-redir '=https' --tlsv1.2 --fail --location --retry 2 "https://github.com/ipfs/kubo/releases/download/$version/$asset" --output "$temp/archive"
if command -v shasum >/dev/null 2>&1; then
  (cd "$temp" && printf '%s  archive\n' "$hash" | shasum -a 256 -c -)
else
  (cd "$temp" && printf '%s  archive\n' "$hash" | sha256sum -c -)
fi
tar -xzOf "$temp/archive" kubo/ipfs > "$temp/ipfs"
chmod 700 "$temp/ipfs"
mv "$temp/ipfs" "$dir/bin/ipfs"
"$dir/bin/ipfs" version
