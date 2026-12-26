// Runs inside the operator's bridge. Only return health flags to the host.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const url = new URL('http://127.0.0.1:' + Number(process.env.MCP_LISTEN_PORT || 8790) + '/mcp');
const client = new Client({ name: 'setup', version: '1' });
await client.connect(new StreamableHTTPClientTransport(url, {
  requestInit: { redirect: 'error', headers: { Authorization: 'Bearer ' + process.env.MCP_TOKEN } },
}));
const result = await client.callTool({ name: 'get_system_status', arguments: {} });
if (result.isError) process.exit(1);
const status = JSON.parse(result.content[0].text);
console.log(JSON.stringify({ ari: status.ari_connected === true, phone: status.extension_1001_state === 'online' }));
await client.close();
