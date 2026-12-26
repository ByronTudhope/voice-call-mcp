import { config, log } from './config.ts';
import { Ari } from './ari.ts';
import { startMediaServer } from './media.ts';
import { CallManager } from './calls.ts';
import { startMcp } from './mcp.ts';
import { database } from './store.ts';
import { recoverCallbacks } from './callbacks.ts';
import { startDashboard } from './admin/server.ts';

function fatal(msg: string, code = 78): never {
  console.error(`\n[mcp-voice-calls-bridge] ${msg}\n`);
  process.exit(code);
}

if (config.mode === 'live' && !config.xaiKey) {
  fatal('GROK_MODE=live but XAI_API_KEY is not set. Add it to .env (./scripts/set-xai-key.sh), or set GROK_MODE=mock to test without it.');
}
if (!config.ariPassword) fatal('ARI_PASSWORD is not set. Run ./scripts/init-env.sh.');
if (!config.mcpToken || config.mcpToken.length < 32) fatal('MCP_TOKEN is missing or too short. Run ./scripts/init-env.sh.');
if (!config.mediaPassword) fatal('MEDIA_WS_PASSWORD is not set. Run ./scripts/init-env.sh.');

try { database(); recoverCallbacks(); } catch (e: any) { fatal(e.message); }
log('main', `starting mcp-voice-calls bridge: voice=${config.mode === 'live' ? 'LIVE xAI' : 'MOCK'} model=${config.model} allowlist=${config.allowedExtensions.join(',')}`);
const ari = new Ari(config.ariUrl, config.ariUser, config.ariPassword, config.ariApp);
const calls = new CallManager(ari);
const media = startMediaServer(config.mediaPort, config.mediaUser, config.mediaPassword, (conn) => calls.attachMedia(conn), config.mediaHost);
const mcp = startMcp(calls, ari);
const dashboard = startDashboard(calls, ari);
dashboard?.on('error', () => log('dashboard', 'Cannot listen. Check DASHBOARD_PORT and local permissions.'));
ari.start();

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  log('main', 'shutting down');
  setTimeout(() => process.exit(1), 9000).unref();
  mcp.close();
  dashboard?.close();
  media.close();
  await calls.shutdown();
  ari.stop();
  setTimeout(() => process.exit(0), 300);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
