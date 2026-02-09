#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT_DIR"

echo "[linux-regression] install dependencies"
npm ci

echo "[linux-regression] typecheck"
npm run typecheck

echo "[linux-regression] tests"
npm test

echo "[linux-regression] build"
npm run build

TMP_HOME="$(mktemp -d)"
trap 'rm -rf "$TMP_HOME"' EXIT

echo "[linux-regression] onboard smoke"
HOME="$TMP_HOME" node dist/cli/index.js onboard --force >/dev/null

echo "[linux-regression] status smoke"
HOME="$TMP_HOME" node dist/cli/index.js status >/dev/null

echo "[linux-regression] gateway help smoke"
node dist/cli/index.js gateway --help >/dev/null

echo "[linux-regression] done"
