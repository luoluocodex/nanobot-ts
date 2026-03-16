#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
BASELINE_FILE="$ROOT_DIR/migration/baseline.json"

if [ ! -f "$BASELINE_FILE" ]; then
  echo "[upstream-drift] baseline file not found: $BASELINE_FILE"
  exit 1
fi

if ! command -v git >/dev/null 2>&1; then
  echo "[upstream-drift] git command not found"
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "[upstream-drift] node command not found"
  exit 1
fi

UPSTREAM_REPO="$(node -e "const fs=require('fs');const b=JSON.parse(fs.readFileSync('$BASELINE_FILE','utf8'));process.stdout.write(b.upstream.repo)")"
UPSTREAM_REF="$(node -e "const fs=require('fs');const b=JSON.parse(fs.readFileSync('$BASELINE_FILE','utf8'));process.stdout.write(b.upstream.ref)")"
UPSTREAM_URL="https://github.com/${UPSTREAM_REPO}.git"
FAIL_ON_BLOCKING="${DRIFT_FAIL_ON_BLOCKING:-1}"

DEFAULT_BRANCH="$(git ls-remote --symref "$UPSTREAM_URL" HEAD | awk '/^ref:/ {sub("refs/heads/", "", $2); print $2; exit}')"
if [ -z "$DEFAULT_BRANCH" ]; then
  DEFAULT_BRANCH="main"
fi

TARGET_SHA="$(git ls-remote "$UPSTREAM_URL" "refs/heads/${DEFAULT_BRANCH}" | awk '{print $1; exit}')"
if [ -z "$TARGET_SHA" ]; then
  echo "[upstream-drift] failed to resolve default branch HEAD for ${DEFAULT_BRANCH}"
  exit 1
fi

if [ "$UPSTREAM_REF" = "$TARGET_SHA" ]; then
  echo "[upstream-drift] no upstream drift detected (baseline == default HEAD)"
  exit 0
fi

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT
UPSTREAM_DIR="$WORK_DIR/upstream"

git init -b main "$UPSTREAM_DIR" >/dev/null
git -C "$UPSTREAM_DIR" remote add origin "$UPSTREAM_URL"

echo "[upstream-drift] fetch baseline ref ${UPSTREAM_REF}"
git -C "$UPSTREAM_DIR" fetch --depth 1 --no-tags origin "$UPSTREAM_REF" >/dev/null
BASE_SHA="$(git -C "$UPSTREAM_DIR" rev-parse FETCH_HEAD)"

echo "[upstream-drift] fetch default branch ${DEFAULT_BRANCH}"
git -C "$UPSTREAM_DIR" fetch --depth 1 --no-tags origin "$DEFAULT_BRANCH" >/dev/null
TARGET_SHA="$(git -C "$UPSTREAM_DIR" rev-parse FETCH_HEAD)"

if [ "$BASE_SHA" = "$TARGET_SHA" ]; then
  echo "[upstream-drift] no upstream drift detected (baseline == default HEAD)"
  exit 0
fi

SCOPE_PATHS=(
  "nanobot/config"
  "nanobot/agent"
  "nanobot/providers"
  "nanobot/channels"
  "nanobot/templates"
  "bridge"
)

mapfile -t CHANGED_FILES < <(git -C "$UPSTREAM_DIR" diff --name-only "$BASE_SHA" "$TARGET_SHA" -- "${SCOPE_PATHS[@]}")

if [ "${#CHANGED_FILES[@]}" -eq 0 ]; then
  echo "[upstream-drift] upstream changed, but no diff in monitored scopes"
  exit 0
fi

BLOCKING_CHANGES=()
WARNING_CHANGES=()

for file in "${CHANGED_FILES[@]}"; do
  case "$file" in
    nanobot/config/*|nanobot/channels/*|nanobot/providers/*|bridge/*)
      BLOCKING_CHANGES+=("$file")
      ;;
    *)
      WARNING_CHANGES+=("$file")
      ;;
  esac
done

echo "[upstream-drift] baseline=${BASE_SHA}"
echo "[upstream-drift] target=${TARGET_SHA}"

if [ "${#BLOCKING_CHANGES[@]}" -gt 0 ]; then
  echo "[upstream-drift] blocking changes detected:"
  for file in "${BLOCKING_CHANGES[@]}"; do
    echo "  - $file"
  done
fi

if [ "${#WARNING_CHANGES[@]}" -gt 0 ]; then
  echo "[upstream-drift] warning changes detected:"
  for file in "${WARNING_CHANGES[@]}"; do
    echo "  - $file"
  done
fi

if [ "${#BLOCKING_CHANGES[@]}" -gt 0 ] && [ "$FAIL_ON_BLOCKING" = "1" ]; then
  echo "[upstream-drift] fail due to blocking changes"
  exit 1
fi

echo "[upstream-drift] completed"
