# MCP client config templates

Copy a file outside this checkout, replace the placeholders in the copy, and point your client at it. Nothing in here is a real host or token.

| Placeholder | Replace with |
|---|---|
| `YOUR_HOST` | Hostname only. The templates already append `:8443`. With `tailscale serve` (see [docs/setup.md](../docs/setup.md#7-connect-grok-bot-or-another-mcp-client)) that is `<machine>.<tailnet>.ts.net`, so the URL becomes `https://<machine>.<tailnet>.ts.net:8443/mcp`. On the same machine use `http://127.0.0.1:8790/mcp` instead. |
| `/ABSOLUTE/PATH/TO/voice-call-mcp/bridge/src/stdio.ts` | In Claude Desktop, use the actual path on the computer running the client. The bridge can run on a different machine. |
| `YOUR_MCP_TOKEN` | `MCP_TOKEN` from the bridge `.env`. Never commit a file with the real token in it. |

For a local bridge replace the **entire URL**, including the scheme and port. For a remote bridge keep HTTPS and use the private hostname. Leave VS Code’s `${input:mcp-voice-calls-token}` intact so it can prompt you. Protect any file containing a token and keep it out of Git.

The endpoint is `POST /mcp` (Streamable HTTP, stateless) with header `Authorization: Bearer <MCP_TOKEN>`.

| File | Client | Where it goes |
|---|---|---|
| [`cursor.mcp.json`](cursor.mcp.json) | Cursor | `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project) |
| [`claude-code.sh`](claude-code.sh) | Claude Code | Run the configured copy for user scope. Alternatively use [`claude-code.mcp.json`](claude-code.mcp.json) as a project `.mcp.json` |
| [`claude-desktop.json`](claude-desktop.json) | Claude Desktop | `claude_desktop_config.json`. Uses the [stdio wrapper](../docs/setup.md#stdio-clients-claude-desktop), so it needs Node 23.6 or newer and `npm ci` run in `bridge/` |
| [`vscode.mcp.json`](vscode.mcp.json) | VS Code | `.vscode/mcp.json`; the token is asked for once and stored by VS Code |
| [`generic-http.json`](generic-http.json) | Anything else that speaks Streamable HTTP | Map the fields to your client's settings |
| [`curl-check.sh`](curl-check.sh) | Any shell | Run the configured copy. Look for `result.tools` in the JSON response |

Client config formats change between releases. If a field name here no longer matches, keep the URL and the
`Authorization` header and follow your client's current docs for the rest.
