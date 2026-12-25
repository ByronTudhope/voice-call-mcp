#!/usr/bin/env bash
# Run an Asterisk CLI command:  ./scripts/ast.sh "pjsip show endpoints"
# Asterisk in Docker: set AST_CONTAINER=<container name> (in your shell or .env). Otherwise runs `sudo asterisk -rx`.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -z "${AST_CONTAINER:-}" ] && [ -f .env ] && AST_CONTAINER="$(sed -n 's/^AST_CONTAINER=//p' .env | tail -1)"
if [ -n "${AST_CONTAINER:-}" ]; then exec docker exec "$AST_CONTAINER" asterisk -rx "$*"; fi
exec sudo asterisk -rx "$*"
