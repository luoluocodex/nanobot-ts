#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT_DIR"

if ! command -v docker >/dev/null 2>&1; then
  echo "[docker-regression] docker command not found"
  exit 2
fi

IMAGE_TAG="${IMAGE_TAG:-nanobot-ts:phase5-smoke}"
CONTAINER_NAME="${CONTAINER_NAME:-nanobot-ts-phase5-smoke}"

cleanup() {
  docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "[docker-regression] build image ${IMAGE_TAG}"
docker build -t "$IMAGE_TAG" -f Dockerfile .

echo "[docker-regression] status smoke"
docker run --rm "$IMAGE_TAG" status >/dev/null

echo "[docker-regression] start gateway container with restart policy"
docker run -d \
  --name "$CONTAINER_NAME" \
  --restart unless-stopped \
  -p 18790:18790 \
  "$IMAGE_TAG" gateway --host 0.0.0.0 --port 18790 --heartbeat-ms 2000 >/dev/null

echo "[docker-regression] wait for healthcheck"
deadline=$((SECONDS + 60))
while true; do
  health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$CONTAINER_NAME")"
  if [ "$health" = "healthy" ]; then
    break
  fi
  if [ "$health" = "unhealthy" ] || [ "$SECONDS" -ge "$deadline" ]; then
    echo "[docker-regression] container health is $health"
    docker logs "$CONTAINER_NAME" || true
    exit 1
  fi
  sleep 2
done

restart_policy="$(docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$CONTAINER_NAME")"
if [ "$restart_policy" != "unless-stopped" ]; then
  echo "[docker-regression] unexpected restart policy: ${restart_policy}"
  exit 1
fi

echo "[docker-regression] done"
