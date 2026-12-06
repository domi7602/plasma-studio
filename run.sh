#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

APP="${CARGO_TARGET_DIR:-target}/release/plasma-studio"
BUILD=false
if [[ "${1:-}" == "--build" ]]; then
  BUILD=true
  shift
fi

if [[ "$BUILD" == true || ! -x "$APP" ]]; then
  cargo build --locked --release
fi

exec "$APP" "$@"
