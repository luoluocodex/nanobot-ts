#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BASELINE_FILE="$ROOT_DIR/migration/baseline.json"
FIXTURES_DIR="$ROOT_DIR/migration/fixtures"

if ! command -v node >/dev/null 2>&1; then
  echo "[error] node is required to read baseline.json (not found in PATH)." >&2
  exit 1
fi

if [[ ! -f "$BASELINE_FILE" ]]; then
  echo "[error] baseline file not found: $BASELINE_FILE" >&2
  exit 1
fi

read_json_value() {
  local key="$1"
  node -e "
const fs = require('fs');
const data = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
const keys = process.argv[2].split('.');
let cur = data;
for (const k of keys) cur = cur?.[k];
if (cur === undefined || cur === null) process.exit(2);
process.stdout.write(String(cur));
" "$BASELINE_FILE" "$key"
}

UPSTREAM_REPO="$(read_json_value 'upstream.repo')"
UPSTREAM_REF="$(read_json_value 'upstream.ref')"
UPSTREAM_URL="https://github.com/${UPSTREAM_REPO}.git"

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

mkdir -p "$FIXTURES_DIR"

UPSTREAM_DIR="$WORK_DIR/upstream"
git init -b main "$UPSTREAM_DIR" >/dev/null

git -C "$UPSTREAM_DIR" remote add origin "$UPSTREAM_URL"
git -C "$UPSTREAM_DIR" fetch --depth 1 origin "$UPSTREAM_REF" >/dev/null
git -C "$UPSTREAM_DIR" checkout --detach FETCH_HEAD >/dev/null

mkdir -p "$FIXTURES_DIR/upstream-workspace"
mkdir -p "$FIXTURES_DIR/upstream-snapshots"

cp -R "$UPSTREAM_DIR/nanobot/templates/." "$FIXTURES_DIR/upstream-workspace/"
mkdir -p "$FIXTURES_DIR/upstream-workspace/memory"
cp "$UPSTREAM_DIR/nanobot/config/schema.py" "$FIXTURES_DIR/upstream-snapshots/config-schema.py"
cp "$UPSTREAM_DIR/nanobot/config/loader.py" "$FIXTURES_DIR/upstream-snapshots/config-loader.py"
cp "$UPSTREAM_DIR/nanobot/cli/commands.py" "$FIXTURES_DIR/upstream-snapshots/cli-commands.py"
cp "$UPSTREAM_DIR/nanobot/utils/helpers.py" "$FIXTURES_DIR/upstream-snapshots/utils-helpers.py"

node -e "
const fs = require('fs');
const path = require('path');
const manifest = {
  exportedAt: new Date().toISOString(),
  upstream: {
    repo: process.argv[1],
    ref: process.argv[2]
  },
  fixtures: [
    'upstream-workspace/**/*',
    'upstream-snapshots/config-schema.py',
    'upstream-snapshots/config-loader.py',
    'upstream-snapshots/cli-commands.py',
    'upstream-snapshots/utils-helpers.py'
  ]
};
fs.writeFileSync(path.join(process.argv[3], 'export-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
" "$UPSTREAM_REPO" "$UPSTREAM_REF" "$FIXTURES_DIR"

echo "[ok] fixtures exported to $FIXTURES_DIR"
