#!/usr/bin/env bash
set -euo pipefail

# Export compatibility fixtures for the TypeScript migration project
# from the pinned upstream nanobot baseline.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BASELINE_FILE="$ROOT_DIR/migration/baseline.json"
FIXTURES_DIR="$ROOT_DIR/migration/fixtures"

if [[ ! -f "$BASELINE_FILE" ]]; then
  echo "[error] baseline file not found: $BASELINE_FILE" >&2
  exit 1
fi

mkdir -p "$FIXTURES_DIR"

echo "[todo] implement upstream fixture export based on $BASELINE_FILE"
echo "[todo] output fixtures into $FIXTURES_DIR"
