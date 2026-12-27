#!/usr/bin/env node
// Entry point: stdio MCP server that forwards to the running bridge over HTTP.
//   MCP_TOKEN=... [MCP_URL=http://127.0.0.1:8790/mcp] node src/stdio.ts
// Config comes from the environment only. Diagnostics go to stderr; stdout is the MCP protocol.
import { startStdioProxy } from './stdio-proxy.ts';

const err = (m: string) => process.stderr.write(`mcp-voice-calls-stdio: ${m}\n`);
const url = process.env.MCP_URL || `http://127.0.0.1:${process.env.MCP_LISTEN_PORT || 8790}/mcp`;
const token = process.env.MCP_TOKEN ?? '';
if (!token) { err('MCP_TOKEN is not set (use a token from Agent connections)'); process.exit(2); }

let proxy;
try { proxy = await startStdioProxy({ url, token }); }
catch (e: any) { err(e.message ?? String(e)); process.exit(1); }

const stop = () => { void proxy.close().finally(() => process.exit(0)); setTimeout(() => process.exit(0), 2000).unref(); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
process.stdin.on('end', stop);   // the client closed our stdin: it is gone
process.stdin.on('close', stop);
await proxy.closed;
process.exit(0);
