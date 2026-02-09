#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

echo "=== Running mapped docker regression ==="
bash scripts/regression/docker-regression.sh
echo "=== Docker regression passed ==="
