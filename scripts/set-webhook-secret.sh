#!/usr/bin/env bash
# Store CALL_WEBHOOK_SECRET in .env (input hidden, never echoed) and restart the bridge.
# The secret signs each call-start webhook body: X-Hub-Signature-256: sha256=<hex HMAC-SHA256>.
# Undo: edit .env and clear CALL_WEBHOOK_SECRET (header is then omitted), then `docker compose up -d bridge`.
set -euo pipefail
cd "$(dirname "$0")/.."
read -rsp "Paste the webhook secret (input hidden): " K; echo
[ -n "$K" ] || { echo "No secret entered."; exit 1; }
case "$K" in *"'"*|*'\'*|*$'\r'*) echo "Use a single-line secret without apostrophes or backslashes."; exit 1;; esac
K="'$K'"  # literal Compose value, including dollar signs and spaces
chmod 600 .env
if grep -q '^CALL_WEBHOOK_SECRET=' .env; then
  KEY="$K" perl -i -pe 's/^CALL_WEBHOOK_SECRET=.*$/CALL_WEBHOOK_SECRET=$ENV{KEY}/' .env
else
  printf 'CALL_WEBHOOK_SECRET=%s\n' "$K" >> .env
fi
unset K
docker compose up -d bridge
echo "Secret saved to .env (chmod 600), bridge restarted. Check: docker logs mcp-voice-calls-bridge | tail"
