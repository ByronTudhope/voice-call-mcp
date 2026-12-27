import { z } from 'zod';
import { createMcpClient, listMcpClients, mcpScopes, revokeMcpClient, type McpScope } from '../access-store.ts';
import { equipment } from './equipment.ts';

const clientInput = z.object({
  name: z.string().trim().min(1).max(65).regex(/^[^\p{C}]+$/u),
  scopes: z.array(z.enum(Object.keys(mcpScopes) as McpScope[])).max(Object.keys(mcpScopes).length),
  agentId: z.string().max(64).optional(),
});

export function clientView(dir: string) {
  return { clients: listMcpClients(dir), scopeOptions: mcpScopes };
}

export function issueClient(dir: string, input: unknown) {
  const parsed = clientInput.safeParse(input);
  if (!parsed.success) throw new Error('Enter a client name and choose valid permissions.');
  const { name, scopes, agentId } = parsed.data;
  if (agentId && !equipment(process.env).data.assistants.some(agent => agent.id === agentId)) {
    throw new Error('Choose a saved agent connection.');
  }
  return createMcpClient(dir, name, [...new Set(scopes)], agentId || undefined);
}

export function disableClient(dir: string, id: unknown) {
  if (typeof id !== 'string' || !/^(?:legacy|[a-f0-9-]{36})$/.test(id) || !revokeMcpClient(dir, id)) {
    throw new Error('This client is no longer listed.');
  }
  return clientView(dir);
}
