#!/usr/bin/env sh
# Checks the URL and token from a shell: lists tools on the stateless endpoint. Replace the placeholders.
# The server is stateless and answers with plain JSON; both Accept types are required by the MCP transport.
URL="https://YOUR_HOST:8443/mcp"
TOKEN="YOUR_MCP_TOKEN"
curl -fsS "$URL" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
