#!/bin/sh
set -eu

BASE_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"

if [ -f "$BASE_DIR/.env" ]; then
  set -a
  # The project .env format uses shell-compatible assignments and inline comments.
  . "$BASE_DIR/.env"
  set +a
fi

cd "$BASE_DIR"
export NODE_ENV=production
exec "$BASE_DIR/bin/node" "$BASE_DIR/app/src/index.js" "$@"
