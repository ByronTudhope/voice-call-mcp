import { testDataDir } from './test-data.ts';
// stdio MCP wrapper: real bridge MCP server (fake ARI) on a free port <- src/stdio.ts child process <- MCP stdio client.
// Run: node test/stdio-check.ts
import net from 'node:net';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const freePort = () => new Promise<number>((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });
const port = await freePort();
const TOKEN = 'stdio-test-token-0123456789abcdef0123456789';
Object.assign(process.env, {
  MCP_LISTEN_PORT: String(port), MCP_LISTEN_HOST: '127.0.0.1', MCP_TOKEN: TOKEN, DATA_DIR: testDataDir(),
  ALLOWED_EXTENSIONS: '1001', PROMPT_FILE: '/nonexistent', OPERATOR_RULES_FILE: '/nonexistent',
});
delete process.env.CALL_WEBHOOK_URL;
const { CallManager } = await import('../src/calls.ts');
const { startMcp } = await import('../src/mcp.ts');

class FakeAri extends EventEmitter {
  connected = true;
  channels: unknown = [];
  async endpoint() { return { state: 'online' }; }
  async req(_method: string, path: string) { return path === '/channels' ? this.channels : {}; }
}
const ari = new FakeAri();
const calls = new CallManager(ari as any);
const httpServer = startMcp(calls, ari as any);
await new Promise((r) => httpServer.once('listening', r));

let pass = 0, fail = 0;
const ok = (c: boolean, m: string, d?: unknown) => { if (c) pass++; else fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${m}${d !== undefined ? '  -- ' + JSON.stringify(d) : ''}`); };
const STDIO = path.join(import.meta.dirname, '..', 'src', 'stdio.ts');
const cleanEnv = (extra: Record<string, string>) => {
  const e: Record<string, string> = {};
  for (const k of ['PATH', 'HOME', 'NODE_NO_WARNINGS']) if (process.env[k]) e[k] = process.env[k]!;
  return { ...e, ...extra };
};

// 1) forwards tools/list and tools/call over a real stdio pipe
{ const t = new StdioClientTransport({ command: process.execPath, args: [STDIO], env: cleanEnv({ MCP_URL: `http://127.0.0.1:${port}/mcp`, MCP_TOKEN: TOKEN }), stderr: 'pipe' });
  const client = new Client({ name: 'stdio-test', version: '0' });
  await client.connect(t);
  const names = (await client.listTools()).tools.map((x) => x.name);
  ok(['make_call', 'list_callbacks', 'close_callback', 'get_system_status', 'send_dtmf', 'hang_up', 'wait_for_call_event'].every((n) => names.includes(n)), 'tools/list returns the bridge tools', names.length);
  const direct = (await client.callTool({ name: 'get_system_status', arguments: {} })) as any;
  const sys = JSON.parse(direct.content[0].text);
  ok(!direct.isError && sys.ari_connected === true && sys.active_calls === 0, 'tools/call get_system_status is forwarded and parsed', { ari: sys.ari_connected });
  ok(sys.maintenance_idle, 'an empty bridge and PBX are idle');
  for (const channels of [[{ id: 'direct-phone' }], undefined]) {
    ari.channels = channels;
    const busy = (await client.callTool({ name: 'get_system_status', arguments: {} })) as any;
    ok(JSON.parse(busy.content[0].text).maintenance_idle === false, 'an active or unknown PBX defers updates');
  }
  ari.channels = [];
  const bad = (await client.callTool({ name: 'get_call_status', arguments: { call_id: 'call_nope' } })) as any;
  ok(bad.isError === true && /Unknown call/.test(bad.content[0].text), 'a tool error comes back as isError, not a protocol failure');
  const noArgs = await client.callTool({ name: 'make_call', arguments: { destination: '1001' } }).then((r: any) => (r.isError ? String(r.content?.[0]?.text) : 'accepted'), (e) => String(e.message));
  ok(/objective|confirm|invalid|required/i.test(noArgs), 'argument validation errors from the bridge are passed through', noArgs.slice(0, 120));
  await client.close();
  ok(true, 'client close shuts the wrapper down without hanging'); }

// 2) wrong token: wrapper exits 1, says why, never prints the token, stdout stays empty
const run = (env: Record<string, string>) => new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
  const c = spawn(process.execPath, [STDIO], { env: cleanEnv(env) });
  let out = '', err = ''; c.stdout.on('data', (d) => (out += d)); c.stderr.on('data', (d) => (err += d));
  const t = setTimeout(() => c.kill(), 15000);
  c.on('close', (code) => { clearTimeout(t); resolve({ code, out, err }); });
  c.stdin.end();
});
{ const r = await run({ MCP_URL: `http://127.0.0.1:${port}/mcp`, MCP_TOKEN: 'wrong-token-wrong-token-wrong-token-0000' });
  ok(r.code === 1 && /rejected the token/.test(r.err) && r.out === '', 'wrong token: exit 1, clear message, empty stdout', { code: r.code, err: r.err.trim() });
  ok(!r.err.includes('wrong-token-wrong'), 'the token is never printed'); }
// 3) no token
{ const r = await run({ MCP_URL: `http://127.0.0.1:${port}/mcp` });
  ok(r.code === 2 && /MCP_TOKEN is not set/.test(r.err) && r.out === '', 'missing token: exit 2 with a hint'); }
// 4) nothing listening
{ const dead = await freePort();
  const r = await run({ MCP_URL: `http://127.0.0.1:${dead}/mcp?x=secret`, MCP_TOKEN: TOKEN });
  ok(r.code === 1 && /cannot reach the bridge at http:\/\/127\.0\.0\.1:\d+\/mcp/.test(r.err) && !r.err.includes('secret') && r.out === '', 'unreachable bridge: exit 1, clear message, no query string echoed', r.err.trim()); }
// 5) invalid URL
{ const r = await run({ MCP_URL: 'not a url', MCP_TOKEN: TOKEN });
  ok(r.code === 1 && /MCP_URL/.test(r.err), 'invalid MCP_URL rejected'); }
// 6) bridge goes away mid-session: the call fails cleanly, the wrapper survives
{ const t = new StdioClientTransport({ command: process.execPath, args: [STDIO], env: cleanEnv({ MCP_URL: `http://127.0.0.1:${port}/mcp`, MCP_TOKEN: TOKEN }), stderr: 'pipe' });
  const client = new Client({ name: 'stdio-test', version: '0' });
  await client.connect(t);
  httpServer.close(); httpServer.closeAllConnections?.();
  const msg = await client.callTool({ name: 'get_system_status', arguments: {} }).then(() => 'resolved', (e) => String(e.message));
  ok(/bridge/.test(msg) && !msg.includes(TOKEN), 'bridge down mid-session: error returned to the client, no token in it', msg.slice(0, 160));
  const still = await client.ping().then(() => true, () => false);
  ok(still, 'wrapper still answers after an upstream failure');
  await client.close(); }

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
