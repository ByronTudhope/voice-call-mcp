import { chmodSync, existsSync, lstatSync, unlinkSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import path from 'node:path';
import { config, log } from './config.ts';
import { database } from './store.ts';
import type { Ari } from './ari.ts';
import type { CallManager } from './calls.ts';

export function maintenanceLocked(): boolean {
  return existsSync(path.join(config.dataDir, '.update-maintenance'));
}

export async function maintenanceStatus(calls: CallManager, ari: Ari) {
  const channels = ari.connected ? await ari.req('GET', '/channels').catch(() => undefined) : undefined;
  return {
    ari: ari.connected,
    ...(process.env.VOICE_MANAGER_TOKEN ? {schema:Number(database().prepare('PRAGMA user_version').get()?.user_version)} : {}),
    calls: calls.activeCount(),
    locked: maintenanceLocked(),
    idle: calls.idleForUpdate() && ((!config.ariPassword && !config.mediaPassword && !!process.env.VOICE_MANAGER_TOKEN) ||
      (ari.connected && Array.isArray(channels) && channels.length === 0)),
  };
}

// The host updater runs inside the service container and can read this socket
// in the private data directory even when all MCP clients have been revoked.
export function startMaintenanceSocket(calls: CallManager, ari: Ari) {
  // Some desktop filesystems cannot bind Unix sockets across the VM boundary.
  const file = path.join(process.env.VOICE_MANAGER_TOKEN ? '/tmp' : config.dataDir, '.update-status.sock');
  const server = createServer(socket => {
    socket.on('error', () => socket.destroy());
    socket.setTimeout(3500, () => socket.destroy());
    void maintenanceStatus(calls, ari).then(status => socket.end(JSON.stringify(status)), () => socket.destroy());
  });
  const listen = () => server.listen(file, () => chmodSync(file, 0o600));
  let retried = false;
  server.on('error', (error: NodeJS.ErrnoException) => {
    const previous = lstatSync(file, { throwIfNoEntry: false });
    if (retried || error.code !== 'EADDRINUSE' || !previous?.isSocket()) {
      log('maintenance', 'Unable to open the private updater socket.');
      return;
    }
    const probe = createConnection(file);
    probe.once('connect', () => probe.destroy());
    probe.once('error', (failure: NodeJS.ErrnoException) => {
      const current = lstatSync(file, { throwIfNoEntry: false });
      if (failure.code !== 'ECONNREFUSED' || !current?.isSocket() || current.ino !== previous.ino) return;
      retried = true;
      unlinkSync(file);
      listen();
    });
  });
  listen();
  return server;
}
