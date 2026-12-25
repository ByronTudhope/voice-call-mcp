#!/usr/bin/env sh
# Adds the bridge to Claude Code for your user. Replace the two placeholders first.
# Replace --scope user with --scope project to write it to .mcp.json in the current repository instead (do not commit the token).
claude mcp add --transport http --scope user mcp-voice-calls \
  "https://YOUR_HOST:8443/mcp" \
  --header "Authorization: Bearer YOUR_MCP_TOKEN"
