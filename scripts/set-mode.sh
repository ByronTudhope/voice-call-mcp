#!/usr/bin/env bash
# ./scripts/set-mode.sh mock|live  - switch the voice backend and restart the bridge.
set -euo pipefail
cd "$(dirname "$0")/.."
m="${1:?usage: set-mode.sh mock|live}"
[ "$m" = mock ] || [ "$m" = live ] || { echo "mode must be mock or live"; exit 1; }
grep -q '^GROK_MODE=' .env || printf '\nGROK_MODE=mock\n' >> .env
M="$m" perl -i -pe 's/^GROK_MODE=.*$/GROK_MODE=$ENV{M}/' .env
if [ "$m" = mock ]; then
  docker compose --profile mock up -d --force-recreate mock-grok bridge
else
  docker compose up -d --force-recreate bridge
fi
