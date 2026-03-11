#!/usr/bin/env bash
set -euo pipefail

# Count core agent lines in TypeScript source (excluding channels/, cli/, providers/)
cd "$(dirname "$0")/.." || exit 1

echo "nanobot-ts core agent line count"
echo "================================"
echo ""

for dir in agent tools/core tools/impl bus config cron heartbeat session utils skills; do
  if [[ ! -d "src/$dir" ]]; then
    continue
  fi
  count=$(find "src/$dir" -maxdepth 2 -name "*.ts" -exec cat {} + | wc -l)
  printf "  %-16s %5s lines\n" "$dir/" "$count"
done

root=0
if [[ -f "src/index.ts" ]]; then
  root=$((root + $(wc -l < src/index.ts)))
fi
if [[ -f "src/cli/index.ts" ]]; then
  root=$((root + $(wc -l < src/cli/index.ts)))
fi
printf "  %-16s %5s lines\n" "(root)" "$root"

echo ""
total=$(find src -name "*.ts" ! -path "*/channels/*" ! -path "*/cli/*" ! -path "*/providers/*" ! -path "*/skills/*" -exec cat {} + | wc -l)
echo "  Core total:     $total lines"
echo ""
echo "  (excludes: channels/, cli/, providers/, skills/)"
