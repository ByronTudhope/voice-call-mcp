#!/usr/bin/env bash
# Resolve both installations without reading local settings or contacting a PBX.
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d "${TMPDIR:-/tmp}/voice-desktop.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
unset COMPOSE_FILE COMPOSE_ENV_FILES PBX_SSH_USER PBX_SSH_HOST
cp docker-compose.yml compose.desktop.yml "$work/"
cp .env.example "$work/.env"
cd "$work"
export BRIDGE_UID=501 BRIDGE_GID=20 MCP_LISTEN_PORT=8791
desktop=(docker compose -f docker-compose.yml -f compose.desktop.yml --profile mock config)

docker compose -f docker-compose.yml --profile mock config --format json |
  jq -e 'all(.services[]; .network_mode == "host" and .ports == null)' >/dev/null
if "${desktop[@]}" --quiet 2>/dev/null; then
  echo "Missing PBX_SSH_HOST should fail" >&2
  exit 1
fi
PBX_SSH_HOST=pbx.invalid "${desktop[@]}" --format json |
  jq -e '
    .services as $s |
    $s.bridge.network_mode == null and
    $s.bridge.user == "501:20" and
    $s.bridge.environment.MCP_LISTEN_HOST == "0.0.0.0" and
    $s.bridge.environment.ARI_URL == "http://127.0.0.1:8088" and
    $s.bridge.environment.MEDIA_LISTEN_HOST == "127.0.0.1" and
    $s.bridge.environment.MOCK_GROK_URL == "ws://127.0.0.1:8091/v1/realtime" and
    [$s[].ports[]? | [.host_ip, .published, .target]] == [["127.0.0.1", "8791", 8790]] and
    $s["mock-grok"].network_mode == "service:bridge" and
    $s["mock-grok"].environment.MOCK_HOST == "127.0.0.1" and
    $s.tunnel.network_mode == "service:bridge" and
    $s.tunnel.volumes[0].read_only and
    ($s.tunnel.command | index("-oStrictHostKeyChecking=yes") and index("-oExitOnForwardFailure=yes")
      and index(["-L", "127.0.0.1:8088:127.0.0.1:8088"])
      and index(["-R", "127.0.0.1:9099:127.0.0.1:9099"])
      and .[-1] == "pbx.invalid")
  ' >/dev/null
