#!/usr/bin/env sh
set -eu

# Use CLI status command as liveness/readiness probe.
nanobot status >/dev/null 2>&1
