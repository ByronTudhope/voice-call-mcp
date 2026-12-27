import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createServer, isIPv4 } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { parseConfig, settingKeys, validateConfig } from '../../bridge/src/config.ts';
import { installedSystem } from '../../bridge/src/phone-system.ts';
import { validateFields } from '../../bridge/src/admin/fields.ts';
import { readDashboardPassword } from '../../bridge/src/access-store.ts';
import { readEnv, updateEnv } from '../env-file.ts';

type Values = Record<string, string>;
type Field = { key: string; label: string; choices?: string[]; platform?: string; secret?: boolean };
export const fields: Field[] = [
  { key: 'platform', label: 'Installation', choices: ['Linux', 'Docker Desktop'] },
  { key: 'HOST_LAN_IP', label: 'Linux PBX IPv4 address', platform: 'Linux' },
  { key: 'PBX_SSH_HOST', label: 'Linux PBX SSH IPv4 address', platform: 'Docker Desktop' },
  { key: 'PBX_SSH_USER', label: 'SSH forwarding user', platform: 'Docker Desktop' },
  { key: 'ARI_USER', label: 'Asterisk ARI user' },
  { key: 'ARI_PASSWORD', label: 'PBX ARI password', platform: 'Docker Desktop', secret: true },
  { key: 'MEDIA_WS_PASSWORD', label: 'PBX media password', platform: 'Docker Desktop', secret: true },
  { key: 'MCP_LISTEN_PORT', label: 'Local MCP port' },
  { key: 'DASHBOARD_PASSWORD', label: 'Initial dashboard password (optional, 12+ characters locally)', secret: true },
  { key: 'OWNER_NAME', label: 'Owner name' },
  { key: 'OWNER_TIMEZONE', label: 'Time zone (e.g. Europe/London)' },
  { key: 'HOME_COUNTRY_CODE', label: 'Country calling code (optional)' },
  { key: 'AGENT_NAME', label: 'Agent name' },
  { key: 'INBOUND_VOICE_LANGUAGE', label: 'Incoming language (e.g. en)' },
  { key: 'OUTBOUND_VOICE_LANGUAGE', label: 'Outgoing language (e.g. fr)' },
  { key: 'VOICEMAIL_MODE', label: 'Voicemail', choices: ['off', 'always', 'unavailable'] },
  { key: 'HANDOFF_TARGET', label: 'Transfer extension (optional)' },
];

const run = promisify(execFile);
const enabled = (v: string) => /^(true|1|yes|on)$/i.test(v);
const desktop = (env: Values, exists = true) =>
  !!env.PBX_SSH_HOST || (!exists && (process.platform === 'darwin' || !!process.env.WSL_DISTRO_NAME));
const pbxIpv4 = (address: string) => {
  if (!isIPv4(address)) return false;
  const firstOctet = Number(address.split('.')[0]);
  return firstOctet > 0 && firstOctet < 224;
};
function composeFiles(env: Values, dashboardConfigured: boolean) {
  if (!desktop(env)) return [];
  const files = ['-f', 'docker-compose.yml', '-f', 'compose.desktop.yml'];
  if (dashboardConfigured) files.push('-f', 'compose.desktop-dashboard.yml');
  return files;
}

function dashboardEnabled(env: Values, configured: boolean) {
  return configured || (!desktop(env) && !!env.DASHBOARD_PORT &&
    !env.DASHBOARD_ORIGIN && !enabled(env.DASHBOARD_LAN_ENABLED));
}

export async function portFree(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

function validate(env: Values) {
  if (!pbxIpv4(env.PBX_SSH_HOST || env.HOST_LAN_IP)) throw new Error('Enter a reachable IPv4 address for the Linux PBX.');
  if (desktop(env) && !/^[a-z_][a-z0-9_-]*$/i.test(env.PBX_SSH_USER)) throw new Error('Invalid SSH user.');
  if (!/^[a-z0-9_.-]+$/i.test(env.ARI_USER)) throw new Error('Invalid ARI user.');
  if (!/^\d{1,5}$/.test(env.MCP_LISTEN_PORT) || +env.MCP_LISTEN_PORT < 1024 || +env.MCP_LISTEN_PORT > 65535 ||
      (!desktop(env) && [8088, 8091, +(env.MEDIA_PORT || 9099)].includes(+env.MCP_LISTEN_PORT))) {
    throw new Error('Use a distinct MCP port between 1024 and 65535.');
  }
  if (env.HOME_COUNTRY_CODE && !/^[1-9]\d{0,2}$/.test(env.HOME_COUNTRY_CODE)) throw new Error('Enter 1–3 digits for the country code.');
  if (env.MCP_TOKEN && env.MCP_TOKEN.length < 32) throw new Error('Existing MCP token is too short. Rotate it privately.');
  validateConfig(env, parseConfig(env));
}

export class Setup {
  root: string;
  file: string;
  marker: string;
  constructor(root: string) {
    this.root = root;
    this.file = path.join(root, '.env');
    this.marker = path.join(root, 'data', '.setup-mock-passed');
  }

  private load() {
    const exists = fs.existsSync(this.file);
    const original = exists ? readEnv(this.file) : {};
    const env = readEnv(this.file + '.example');
    const managed = new Set<string>();
    const dbPath = path.join(this.root, 'data', 'voice.sqlite');
    if (fs.existsSync(dbPath)) {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='documents'").get()) {
          const row = db.prepare("SELECT value FROM documents WHERE key='dashboard-keys'").get();
          for (const key of JSON.parse(String(row?.value ?? '[]'))) if (settingKeys.has(key)) managed.add(key);
        }
        for (const { key, value } of db.prepare('SELECT key, value FROM settings').all()) {
          if (typeof key !== 'string' || !settingKeys.has(key) || typeof value !== 'string') {
            throw new Error('Unsupported stored setting.');
          }
          env[key] = value;
        }
      } finally { db.close(); }
    }
    for (const [key, value] of Object.entries(original)) if (!managed.has(key)) env[key] = value;
    if (original.ARI_PASSWORD && original.ARI_USER === undefined) env.ARI_USER = 'grokbridge';
    if (original.PBX_SSH_HOST && original.PBX_SSH_USER === undefined) env.PBX_SSH_USER = 'voice-tunnel';
    const dashboardVerifier = !!readDashboardPassword(path.dirname(dbPath));
    const dashboardConfigured = !!env.DASHBOARD_PASSWORD || dashboardVerifier;
    return { exists, original, env, managed, dashboardVerifier, dashboardConfigured };
  }

  private guide(env: Values, dashboardConfigured: boolean) {
    const compose = ['docker', 'compose', ...composeFiles(env, dashboardConfigured)].join(' ') + ' ';
    return [
      desktop(env) ? 'Install Asterisk on Linux. Match the ARI account and both PBX passwords. Follow docs/desktop.md to pin the SSH host key and install the forwarding key.'
        : 'Run ./scripts/render-config.sh and install the files using docs/asterisk.md. Keep ARI on loopback.',
      'Start only after reviewing .env and installing the PBX. Do not restart during calls.',
      compose + (env.GROK_MODE === 'live' ? '' : '--profile mock ') + 'up -d --build',
      env.PHONE_SYSTEM_REVISION ? 'Register your phones using Settings → Extensions in the dashboard. Check phone status on Overview.' :
        'Register extension 1001 on the Linux PBX address using SIP_1001_PASSWORD. Check registration below.',
      'Connect your MCP client using Streamable HTTP at http://127.0.0.1:' + env.MCP_LISTEN_PORT +
        '/mcp. Issue a client token in Agent connections or use an active installation token. See docs/mcp.md.',
      ...(dashboardEnabled(env, dashboardConfigured) ? [(dashboardConfigured ? 'Sign in to' : 'Set your administrator password in') +
        ' the dashboard at ' + (env.DASHBOARD_ORIGIN || 'http://' + (enabled(env.DASHBOARD_LAN_ENABLED) && !desktop(env) ?
          env.HOST_LAN_IP : '127.0.0.1') + ':' + (env.DASHBOARD_PORT || 8789)) + '.'] : []),
    ];
  }

  state() {
    const { exists, env, dashboardVerifier, dashboardConfigured } = this.load();
    const values: Values = {};
    for (const { key, secret } of fields) if (!secret) values[key] = env[key] ?? '';
    values.platform = desktop(env, exists) ? 'Docker Desktop' : 'Linux';
    const system = installedSystem({...env,DATA_DIR:path.join(this.root,'data')});
    const revision = exists ? String(fs.statSync(this.file, { bigint: true }).mtimeNs) : 'new';
    return { fields: fields.filter(field => !dashboardVerifier || field.key !== 'DASHBOARD_PASSWORD'),
      values, revision, guide: this.guide(env, dashboardConfigured), exists, tested: fs.existsSync(this.marker), live: env.GROK_MODE === 'live',
      dialling: enabled(env.ENABLE_REAL_WORLD_DIALLING),
      gateway: system ? system.gateways.some(g=>g.outgoing) : enabled(env.ANDROID_GW_ENABLED) };
  }

  save(input: Values, revision: string) {
    if (revision !== this.state().revision) throw new Error('Settings changed. Reopen setup to review the latest values.');
    const { exists, original, env, managed, dashboardVerifier } = this.load();
    const changes: Values = {};
    for (const { key, label, choices, platform, secret } of fields) {
      if (key === 'DASHBOARD_PASSWORD' && dashboardVerifier) {
        if (input[key]) throw new Error('Change the administrator password in Dashboard access.');
        continue;
      }
      if (platform && input.platform !== platform) continue;
      const value = input[key];
      if (secret && !value && (original[key] || key === 'DASHBOARD_PASSWORD')) continue;
      if (typeof value !== 'string' || value.length > 120 || /[\x00-\x1f]/.test(value) ||
          (!value.trim() && !['HOME_COUNTRY_CODE','HANDOFF_TARGET'].includes(key)) || (choices && !choices.includes(value))) throw new Error('Check ' + label + '.');
      if (platform && secret && !/^[A-Za-z0-9_.-]{16,120}$/.test(value)) throw new Error('Use the generated Linux PBX passwords.');
      if (key !== 'platform' && value !== env[key]) {
        if (managed.has(key)) throw new Error('Change ' + label + ' in the dashboard. It takes precedence over setup.');
        changes[key] = value;
      }
    }
    if (input.platform === 'Linux' && env.PBX_SSH_HOST) changes.PBX_SSH_HOST = '';
    validateFields(changes, { ...env, ...changes, DATA_DIR: path.join(this.root, 'data') });
    validate({ ...env, ...changes,DATA_DIR:path.join(this.root,'data') });
    if (!exists && fs.existsSync(path.join(this.root, 'data', 'voice.sqlite'))) {
      throw new Error('A database exists without .env. Restore the installation credentials before resuming.');
    }
    try { execFileSync('./scripts/init-env.sh', { cwd: this.root, stdio: 'ignore' }); }
    catch { throw new Error('Initialisation failed. Check file ownership, OpenSSL and Perl. Run scripts/init-env.sh as a non-root user.'); }
    const seeded = readEnv(this.file);
    if (Object.entries(original).some(([k, v]) => v && seeded[k] !== v)) throw new Error('Settings changed. Reload and try again.');
    for (const key of ['MCP_TOKEN', 'ARI_PASSWORD', 'MEDIA_WS_PASSWORD']) {
      if (!seeded[key] && !changes[key]) throw new Error('Check ' + key + ' in .env.');
    }
    updateEnv(this.file, changes, seeded);
    return 'Settings saved. Existing credentials and custom prompts were kept unless explicitly changed.';
  }

  async check() {
    const { env, exists, dashboardConfigured } = this.load();
    const results = await Promise.all([['docker', 'info'], ['docker', 'compose', 'version'], ['jq', '--version'],
      ['openssl', 'version'], ['perl', '-v'], ['bash', '--version']].map(async ([cmd, ...args]) => {
      const ok = await run(cmd, args, { timeout: 8000 }).then(() => true, () => false);
      return cmd + (args[0] === 'compose' ? ' compose' : '') + (ok ? ' ready' : ' unavailable');
    }));
    const ports = desktop(env, exists) ? [env.MCP_LISTEN_PORT] : [env.MCP_LISTEN_PORT, env.MEDIA_PORT || '9099', '8091'];
    if (dashboardEnabled(env, dashboardConfigured)) ports.push(env.DASHBOARD_PORT || '8789');
    for (const port of ports) results.push(`Port ${port} ${await portFree(Number(port)) ? 'free' : 'busy or unavailable'}`);
    if (desktop(env, exists)) {
      for (const name of ['known_hosts', 'id_ed25519']) {
        const file = path.join(this.root, '.pbx-ssh', name);
        results.push(name + (fs.existsSync(file) && (name === 'known_hosts' || !(fs.statSync(file).mode & 0o077)) ? ' ready' : ' missing or insecure'));
      }
    }
    return results.join('\n');
  }

  async diagnose() {
    const { env, dashboardConfigured } = this.load();
    const args = ['compose', ...composeFiles(env, dashboardConfigured), 'exec', '-T', 'bridge', 'node',
      '--input-type=module', '-e', fs.readFileSync(path.join(import.meta.dirname, 'diagnose.mjs'), 'utf8')];
    const { stdout } = await run('docker', args, { cwd: this.root, timeout: 15000 }).catch(() => {
      throw new Error('Cannot check the running bridge. Check Docker and the bridge configuration.');
    });
    const status = JSON.parse(stdout);
    return [status.mcp ? 'MCP authentication passed.' : 'Verify MCP access with an issued client token.',
      status.ari ? 'ARI connected.' : 'ARI disconnected. Check ARI credentials and the tunnel.',
      env.PHONE_SYSTEM_REVISION || !status.mcp ? 'Check the status of each registered phone in the dashboard.' :
        status.phone ? 'Extension 1001 registered.' : 'Check softphone 1001 credentials, SIP transport and registration.'].join('\n');
  }

  async mock() {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|HOME|TMPDIR|USER|DOCKER_.*|XDG_.*)$/.test(key)));
    const options = { cwd: this.root, env, maxBuffer: 4_000_000 };
    const image = await run('docker', ['build', '-q', './bridge'], options).catch(() => { throw new Error('Bridge build failed. Check Docker and network access.'); });
    await run('./scripts/ci-mock-calls.sh', [image.stdout.trim()], options).catch(() => {
      throw new Error('Isolated call failed. Check Docker, jq and the mock suite in CONTRIBUTING.md. No live call was placed.');
    });
    fs.mkdirSync(path.dirname(this.marker), { mode: 0o700, recursive: true });
    if (!fs.existsSync(this.marker)) fs.writeFileSync(this.marker, '', { flag: 'wx', mode: 0o600 });
    return 'Passed SIP registration, two-way audio, agent conversation and hangup on a disposable PBX.';
  }

  enable(action: 'live' | 'dialling', confirmation: string, key?: string) {
    const state = this.state();
    if (!state.exists || !state.tested) throw new Error('Save settings and pass the mock call first.');
    const current = readEnv(this.file);
    if (action === 'live' && confirmation === 'ENABLE LIVE VOICE') {
      if (!key || !/^xai-[A-Za-z0-9_-]{16,}$/.test(key)) throw new Error('Check the xAI key format.');
      updateEnv(this.file, { XAI_API_KEY: key, GROK_MODE: 'live' }, current);
      return 'Saved live voice settings. Recreate the bridge to apply. Dialling settings are unchanged.';
    }
    if (action === 'dialling' && confirmation === 'ENABLE PAID CALLS' && state.gateway) {
      updateEnv(this.file, { ENABLE_REAL_WORLD_DIALLING: 'true' }, current);
      return 'Paid calls enabled in .env. Render and install the PBX configuration and recreate the bridge. MCP calls still require approval.';
    }
    throw new Error('Check the confirmation and gateway prerequisites.');
  }
}
