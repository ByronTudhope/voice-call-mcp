// stdio -> Streamable HTTP MCP proxy. Lets clients that only speak stdio (Claude Desktop, some IDEs)
// use the bridge's HTTP MCP server. Tools are forwarded as they are, so nothing here needs to change when
// a tool is added. Imports nothing from config.ts: stdout carries the protocol and must stay clean.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { CallToolRequestSchema, ListToolsRequestSchema, McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';

export interface StdioProxyOptions {
  url: string;            // the bridge's MCP endpoint, e.g. http://127.0.0.1:8790/mcp
  token: string;          // MCP_TOKEN
  requestTimeoutMs?: number; // per forwarded request; wait_for_* tools block up to ~25 s
  transport?: Transport;  // default: stdio. Tests pass an in-memory transport.
}

export interface StdioProxy { close(): Promise<void>; closed: Promise<void> }

/** Endpoint for messages: origin and path only, never a query string or credentials. */
export function describeUrl(url: string): string {
  try { const u = new URL(url); return `${u.origin}${u.pathname}`; } catch { return '(invalid URL)'; }
}

/** What went wrong, in one line, without echoing the token. */
function explain(e: unknown, url: string): string {
  const err = e as { message?: string; code?: unknown; cause?: { code?: string } };
  const code = (typeof err.code === 'number' ? err.code : undefined);
  const msg = String(err.message ?? e);
  if (code === 401 || /\b401\b|unauthori[sz]ed/i.test(msg)) return `the bridge rejected the token (HTTP 401); check MCP_TOKEN`;
  if (err.cause?.code === 'ECONNREFUSED' || /ECONNREFUSED|fetch failed/i.test(msg)) return `cannot reach the bridge at ${describeUrl(url)} (${err.cause?.code ?? 'connection failed'}); is it running, and is MCP_URL right?`;
  return msg.split(/\r?\n/)[0].replace(/Bearer\s+\S+/gi, 'Bearer ***');
}

export async function startStdioProxy(opts: StdioProxyOptions): Promise<StdioProxy> {
  if (!opts.token) throw new Error('MCP_TOKEN is not set');
  let target: URL;
  try { target = new URL(opts.url); } catch { throw new Error('MCP_URL is not a valid URL'); }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') throw new Error('MCP_URL must start with http:// or https://');
  const timeout = opts.requestTimeoutMs ?? 120_000;

  const upstream = new Client({ name: 'mcp-voice-calls-stdio', version: '0.2.0-beta.2' });
  const http = new StreamableHTTPClientTransport(target, { requestInit: { redirect: 'error', headers: { Authorization: `Bearer ${opts.token}` } } });
  try { await upstream.connect(http); }
  catch (e) { await upstream.close().catch(() => undefined); throw new Error(explain(e, opts.url)); }

  const info = upstream.getServerVersion();
  const server = new Server(
    { name: info?.name ?? 'mcp-voice-calls', version: info?.version ?? '0.2.0-beta.2' },
    { capabilities: { tools: {} }, instructions: upstream.getInstructions() },
  );

  const forward = async <T>(fn: () => Promise<T>): Promise<T> => {
    try { return await fn(); }
    catch (e) {
      if (e instanceof McpError) throw e;
      throw new McpError(ErrorCode.InternalError, `mcp-voice-calls bridge: ${explain(e, opts.url)}`);
    }
  };
  server.setRequestHandler(ListToolsRequestSchema, (req, extra) =>
    forward(() => upstream.listTools(req.params, { signal: extra.signal, timeout })));
  server.setRequestHandler(CallToolRequestSchema, (req, extra) =>
    forward(() => upstream.callTool(req.params, undefined, { signal: extra.signal, timeout })) as Promise<any>);

  let resolveClosed!: () => void;
  const closed = new Promise<void>((r) => { resolveClosed = r; });
  let shuttingDown = false;
  const close = async () => {
    if (shuttingDown) return closed;
    shuttingDown = true;
    await upstream.close().catch(() => undefined);
    await server.close().catch(() => undefined);
    resolveClosed();
  };
  server.onclose = () => { void close(); };
  upstream.onclose = () => { void close(); };
  await server.connect(opts.transport ?? new StdioServerTransport());
  return { close, closed };
}
