#!/usr/bin/env bash
# Create .env from .env.example and fill any empty generated secrets with random values.
# Idempotent: existing non-empty values are kept. Secrets are never printed.
# Also creates the git-ignored local folders (data, asterisk/moh) and prompts/trusted-callers.json.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
if [ "$(id -u)" = 0 ]; then
  echo "Run init-env.sh as the non-root account that will manage the bridge." >&2
  exit 1
fi
fresh=false
if [ ! -f .env ]; then
  cp .env.example .env
  fresh=true
fi
chmod 600 .env
if [ -s .env ] && [ -n "$(tail -c 1 .env)" ]; then printf '\n' >> .env; fi
gen() { openssl rand -hex 24; }
if [ "$fresh" = true ] && ! grep -q '^ARI_USER=' .env; then
  printf '%s\n' 'ARI_USER=' >> .env
fi
if grep -qx 'ARI_USER=' .env; then
  VAL="bridge-$(openssl rand -hex 6)" perl -i -pe 's/^ARI_USER=$/ARI_USER=$ENV{VAL}/' .env
  echo 'generated ARI_USER'
fi
for key in ARI_PASSWORD MEDIA_WS_PASSWORD MCP_TOKEN SIP_1001_PASSWORD SIP_1003_PASSWORD SIP_1005_PASSWORD ANDROID_GW_PASSWORD HT813_GW_PASSWORD; do
  grep -qE "^${key}=" .env || echo "${key}=" >> .env   # key added by a newer .env.example
  if grep -qE "^${key}=$" .env; then
    KEY="$key" VAL="$(gen)" perl -i -pe 's/^\Q$ENV{KEY}\E=$/$ENV{KEY}=$ENV{VAL}/' .env
    echo "generated ${key}"
  else
    echo "kept ${key}"
  fi
done
# Compose runs the bridge as the account that owns the private bind mounts.
grep -q '^BRIDGE_UID=' .env || printf '\nBRIDGE_UID=%s\n' "$(id -u)" >> .env
grep -q '^BRIDGE_GID=' .env || printf 'BRIDGE_GID=%s\n' "$(id -g)" >> .env
mkdir -p data/prompts asterisk/moh
chmod 700 data data/prompts
for name in base operator-rules; do
  [ -f "data/prompts/$name.md" ] || cp "prompts/$name.md" "data/prompts/$name.md"
done
[ -f prompts/trusted-callers.json ] || { printf '%s\n' '{"callers":[]}' > prompts/trusted-callers.json; echo "created prompts/trusted-callers.json (edit it)"; }
