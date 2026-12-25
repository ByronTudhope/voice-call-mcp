#!/usr/bin/env bash
# Run a bridge test on a host without Node (e.g. a Linux server), inside the bridge image with host networking:
#   ./scripts/test-docker.sh test/e2e.ts      (needs GROK_MODE=mock; see README)
# Mounts bridge/test at /app/test, .env read-only at /.env (where test/sip-ua.ts loadEnv() looks), prompts, data, src.
# For the complete isolated suite use scripts/ci-mock-calls.sh with a local image.
set -euo pipefail
cd "$(dirname "$0")/.."
exec docker run --rm --user "$(id -u):$(id -g)" --network host -v "$PWD/bridge/test:/app/test:ro" -v "$PWD/.env:/.env:ro" \
  -v "$PWD/prompts:/prompts" -v "$PWD/data:/data" -v "$PWD/bridge/src:/bridge/src:ro" mcp-voice-calls-bridge:local node "${1:-test/e2e.ts}" "${@:2}"
