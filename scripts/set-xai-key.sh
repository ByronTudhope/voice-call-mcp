#!/usr/bin/env bash
# Store the xAI API key in .env (input hidden, never echoed), switch to live mode
# and restart the bridge. Undo: ./scripts/set-mode.sh mock
set -euo pipefail
cd "$(dirname "$0")/.."
read -rsp "Paste your xAI API key (input hidden): " K; echo
[ -n "$K" ] || { echo "No key entered."; exit 1; }
case "$K" in xai-*) ;; *) echo "Warning: key doesn't start with 'xai-' - storing it anyway." ;; esac
case "$K" in *"'"*|*'\'*|*$'\r'*) echo "Use a single-line secret without apostrophes or backslashes."; exit 1;; esac
K="'$K'"  # literal Compose value, including dollar signs and spaces
chmod 600 .env
grep -q '^XAI_API_KEY=' .env || printf '\nXAI_API_KEY=\n' >> .env
grep -q '^GROK_MODE=' .env || printf '\nGROK_MODE=mock\n' >> .env
KEY="$K" perl -i -pe 's/^XAI_API_KEY=.*$/XAI_API_KEY=$ENV{KEY}/; s/^GROK_MODE=.*$/GROK_MODE=live/' .env
unset K
docker compose up -d --force-recreate bridge
echo "Key saved to .env (chmod 600), GROK_MODE=live, bridge restarted. Check: docker logs mcp-voice-calls-bridge | tail"
