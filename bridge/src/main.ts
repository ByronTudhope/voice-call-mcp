import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config, log } from './config.ts';
import { Ari } from './ari.ts';
import { startMediaServer } from './media.ts';
import { CallManager } from './calls.ts';
import { startMcp } from './mcp.ts';
import { database, closeStore } from './store.ts';
import { recoverCallbacks } from './callbacks.ts';
import { startDashboard } from './admin/server.ts';
import { startMaintenanceSocket } from './maintenance.ts';
import { isManagedPbx, managedInstaller, startPbxRecovery } from './admin/pbx.ts';
import { startAndroidGateway, type AndroidGateway } from './android-gateway.ts';

function fatal(msg: string, code = 78): never {
  console.error(`\n[mcp-voice-calls-bridge] ${msg}\n`);
  process.exit(code);
}

// A first installation can configure the phone server from the dashboard.
// A partially configured media connection must never accept calls.
const phoneReady = !!config.ariPassword && !!config.mediaPassword;
if (!!config.ariPassword !== !!config.mediaPassword) fatal('Configure both phone server and media passwords.');
if (config.mcpToken && config.mcpToken.length < 32) fatal('MCP_TOKEN is too short. Run ./scripts/init-env.sh.');
try { database(); recoverCallbacks(); } catch (e: any) { fatal(e.message); }
if (config.mode==='live' && !config.xaiKey) fatal('Add the live voice API key or select Test in Voice providers.');
log('main', 'Starting Voice Calls');
const ari = new Ari(config.ariUrl, config.ariUser, config.ariPassword, config.ariApp);
const calls = new CallManager(ari);
let android: AndroidGateway | undefined;
try {
  android = startAndroidGateway();
  android?.server.on('error', () => log('android', 'Cannot open the Android gateway listener. Check the address and port.'));
} catch {
  log('android', 'Cannot start the Android gateway. Check its listener settings, OpenSSL and access database permissions.');
}
const dashboard = startDashboard(calls, ari, process.env, Date.now, android);
if (!dashboard && !phoneReady) fatal('Set DASHBOARD_PORT to configure a phone server or supply the phone server credentials.');
dashboard?.on('listening', () => {
  const address = dashboard.address();
  if (address && typeof address !== 'string') log('dashboard', 'Listening on ' + address.address + ':' + address.port);
});
dashboard?.on('error', () => {
  if (!phoneReady) fatal('Cannot open the dashboard. Check the address and port.');
  log('dashboard','Cannot open the dashboard. Check the address and port.');
});
const managed = managedInstaller();
// The managed server uses a separate TLS listener on the private container network.
// The external PBX tunnel must never accept the managed phone server's password.
const secureMedia = managed ? startMediaServer(9100,config.mediaUser,() => isManagedPbx() ? config.mediaPassword : '',
  conn=>calls.attachMedia(conn),'0.0.0.0',{
    cert:readFileSync(join(process.env.PBX_CONFIG_DIR!,'bridge.crt')),
    key:readFileSync(join(config.dataDir,'.bridge-media.key')),
  }) : undefined;
let media = phoneReady || managed ? startMediaServer(managed ? 9099 : config.mediaPort, config.mediaUser,
  () => isManagedPbx() ? '' : config.mediaPassword, (conn) => calls.attachMedia(conn), managed ? '0.0.0.0' : config.mediaHost) : undefined;
ari.on('mediaReady', (server:ReturnType<typeof startMediaServer>) => {
  media?.close();
  media = server;
});
const mcp = startMcp(calls, ari);
const maintenance = startMaintenanceSocket(calls, ari);
if (phoneReady) ari.start(process.env.PHONE_SYSTEM_REVISION,isManagedPbx() ? process.env.PBX_RENDER_REVISION : '');
startPbxRecovery(calls,ari);

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  log('main', 'shutting down');
  setTimeout(() => process.exit(1), 9000).unref();
  mcp.close();
  dashboard?.close();
  android?.server.close();
  maintenance.close();
  secureMedia?.close();
  media?.close();
  await calls.shutdown();
  ari.stop();
  closeStore();
  setTimeout(() => process.exit(0), 300);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
