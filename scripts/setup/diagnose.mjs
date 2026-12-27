// Runs inside the operator's bridge. Only return health flags to the host.
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

async function legacyStatus() {
  if (!process.env.MCP_TOKEN) return;
  const host = process.env.MCP_LISTEN_HOST || '127.0.0.1';
  const local = ['0.0.0.0', '::'].includes(host) ? '127.0.0.1' : host;
  const address = local.includes(':') ? '[' + local + ']' : local;
  const url = new URL('http://' + address + ':' + Number(process.env.MCP_LISTEN_PORT || 8790) + '/mcp');
  const client = new Client({ name: 'setup', version: '1' });
  try {
    await client.connect(new StreamableHTTPClientTransport(url, {
      requestInit: { redirect: 'error', headers: { Authorization: 'Bearer ' + process.env.MCP_TOKEN } },
    }));
    const result = await client.callTool({ name: 'get_system_status', arguments: {} });
    if (!result.isError) {
      const status = JSON.parse(result.content[0].text);
      return { mcp: true, ari: status.ari_connected === true, phone: status.extension_1001_state === 'online' };
    }
  } catch { /* An existing installation token may have been revoked. */ }
  finally { await client.close(); }
}

async function hostStatus() {
  return new Promise((resolve, reject) => {
    const socket = createConnection(join(process.env.DATA_DIR || '/data', '.update-status.sock'));
    let data = '';
    socket.setTimeout(4000, () => socket.destroy(new Error('Bridge status timed out')));
    socket.setEncoding('utf8');
    socket.on('data', chunk => data += chunk);
    socket.on('end', () => resolve(data));
    socket.on('error', reject);
  }).then(text => ({ mcp: false, ari: JSON.parse(text).ari === true }));
}

console.log(JSON.stringify(await legacyStatus() ?? await hostStatus()));
