#!/bin/sh
set -eu

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
ARCH="$(uname -m)"
if [ "$ARCH" != "x86_64" ]; then
  echo "This bundle targets Linux x86_64; current architecture is $ARCH." >&2
  exit 1
fi

command -v node >/dev/null 2>&1 || { echo "Node.js is required in the build environment." >&2; exit 1; }
command -v npm >/dev/null 2>&1 || { echo "npm is required in the build environment." >&2; exit 1; }

VERSION="$(node -p "require('./package.json').version")"
OUT="$ROOT/dist/image-depot-linux-x86_64"
ARCHIVE="$ROOT/dist/image-depot-linux-x86_64-v$VERSION.tar.gz"

cd "$ROOT"
npm ci --omit=dev --no-audit --no-fund

rm -rf "$OUT"
mkdir -p "$OUT/bin" "$OUT/app" "$OUT/data/images/UP" "$OUT/data/images/PC" "$OUT/data/images/PE" "$OUT/data/images/error" "$OUT/data/logs"

cp "$(command -v node)" "$OUT/bin/node"
cp -R src scripts node_modules package.json "$OUT/app/"
cp .env.example "$OUT/.env.example"
cp scripts/launch-portable.sh "$OUT/image-depot"
chmod 755 "$OUT/bin/node" "$OUT/image-depot"

cat > "$OUT/BUILD-INFO.txt" <<INFO
ImageDepot $VERSION LTS
Target: Linux x86_64
Runtime: bundled Node.js $(node --version)
Database: MySQL 8.0+ (MySQL 8.4 recommended)
Native image dependency: Sharp for Linux x64 glibc
Host Node.js installation: not required
INFO

mkdir -p "$ROOT/dist"
rm -f "$ARCHIVE"
tar -czf "$ARCHIVE" -C "$ROOT/dist" image-depot-linux-x86_64
echo "Portable runtime bundle created: $ARCHIVE"
