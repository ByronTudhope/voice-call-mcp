import { z } from 'zod';
import { createMcpClient, listAgentLimits, listMcpClients, mcpScopes, revokeMcpClient, saveAgentLimits, type McpScope } from '../access-store.ts';
import { config } from '../config.ts';
import { equipment } from './equipment.ts';

const clientInput = z.object({
  name: z.string().trim().min(1).max(65).regex(/^[^\p{C}]+$/u),
  scopes: z.array(z.enum(Object.keys(mcpScopes) as McpScope[])).max(Object.keys(mcpScopes).length),
  agentId: z.string().max(64).optional(),
});

export function clientView(dir: string) {
  let host = config.mcpHost;
  if (host === '0.0.0.0' || host === '::') host = '127.0.0.1';
  if (host.includes(':')) host = '['+host+']';
  return {
    clients:listMcpClients(dir), scopeOptions:mcpScopes, agentLimits:listAgentLimits(dir),
    serviceLimits:{waitSeconds:config.waitMaxSec,questionSeconds:config.operatorQuestionTimeoutSec,contextChars:config.maxPackChars},
    mcpUrl:'http://'+host+':'+config.mcpPort+'/mcp',
  };
}

const limitsInput = z.object({
  agentId:z.string().max(64), waitSeconds:z.int().min(1).max(2147483).optional(),
  questionSeconds:z.int().min(1).max(2147483).optional(), contextChars:z.int().min(1).max(2147483647).optional(),
});

export function changeAgentLimits(dir: string, input: unknown) {
  const parsed = limitsInput.safeParse(input);
  if (!parsed.success) throw new Error('Enter valid service limits.');
  const { agentId, ...limits } = parsed.data;
  if (!equipment(process.env).data.assistants.some(agent => agent.id === agentId)) {
    throw new Error('Choose a saved agent connection.');
  }
  const { serviceLimits } = clientView(dir);
  if (Object.entries(limits).some(([key,value]) => value !== undefined && value > serviceLimits[key as keyof typeof serviceLimits])) {
    throw new Error('Agent limits cannot exceed the system-wide limits.');
  }
  saveAgentLimits(dir,agentId,limits);
  return clientView(dir);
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
