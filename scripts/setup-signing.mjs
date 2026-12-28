// One-time maintainer setup. No key material goes to the terminal or in arguments.
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';

const repo = 'ByronTudhope/voice-call-mcp';
const check = process.argv[2] === '--check';
const environments = ['signing-linux', 'signing-manifest'];
const names = ['LINUX_SIGNING_KEY', 'LINUX_SIGNING_PRIVATE_KEY', 'VOICE_RELEASE_KEY', 'VOICE_RELEASE_SIGNING_KEY'];

function run(program, args, input) {
  try {
    return execFileSync(program, args, {
      input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 90000,
      env: program === 'gh' ? { ...process.env, GH_HOST: 'github.com' } : process.env,
    }).trim();
  } catch {
    // Child process errors may include captured output.
    throw new Error(`${program} failed during ${args[0]}. Check the tool and your access.`);
  }
}

function preflight() {
  for (const env of environments) {
    const path = `repos/${repo}/environments/${env}`;
    const settings = JSON.parse(run('gh', ['api', path]));
    const reviewers = settings.protection_rules.find(rule => rule.type === 'required_reviewers')?.reviewers;
    const branches = JSON.parse(run('gh', ['api', `${path}/deployment-branch-policies`]));
    if (settings.can_admins_bypass !== false || !settings.deployment_branch_policy?.custom_branch_policies ||
        reviewers?.length !== 1 || reviewers[0].reviewer.login !== repo.split('/')[0] ||
        branches.total_count !== 2 || !['main', 'development'].every(name =>
          branches.branch_policies.some(rule => rule.type === 'branch' && rule.name === name))) {
      throw new Error(`Check reviewer and branch restrictions on ${env}.`);
    }
  }
  for (const scope of [[], ...environments.map(env => ['--env', env])]) {
    for (const kind of ['secret', 'variable']) {
      const existing = JSON.parse(run('gh', [kind, 'list', '--repo', repo, ...scope, '--json', 'name']));
      if (existing.some(item => names.includes(item.name))) {
        throw new Error('Signing is already configured or partially provisioned. Do not replace existing keys.');
      }
    }
  }
}

function generate() {
  const { privateKey } = generateKeyPairSync('ed25519');
  const { x, d } = privateKey.export({ format: 'jwk' });
  // The primary can certify new signing subkeys. Only export the subkey to CI.
  const gpg = `
set -euo pipefail
umask 077
export GNUPGHOME
GNUPGHOME=$(mktemp -d /tmp/voice-gpg.XXXXXXXX)
trap 'gpgconf --kill all >/dev/null 2>&1 || true; rm -rf -- "$GNUPGHOME"' EXIT
opts=(--batch --no-tty --pinentry-mode loopback --passphrase '')
gpg "\${opts[@]}" --quick-generate-key 'Voice Call MCP ${check ? 'test' : 'Linux signing'} <voice-call-mcp@users.noreply.github.com>' ed25519 cert ${check ? '1d' : '0'}
fingerprint=$(gpg --batch --with-colons --list-secret-keys | awk -F: '$1 == "fpr" {print $10; exit}')
gpg "\${opts[@]}" --quick-add-key "$fingerprint" rsa3072 sign ${check ? '1d' : '2y'}
echo "$fingerprint"
for kind in --export-secret-keys --export-secret-subkeys; do
  gpg --batch "$kind" "$fingerprint" | base64 | tr -d '\\n'
  echo
done`;
  let local = false;
  try { run('gpg', ['--version']); local = true; } catch { /* Use the existing Colima VM. */ }
  const output = local ? run('bash', ['-s'], gpg) : run('colima', ['ssh', '--', 'bash', '-s'], gpg);
  const [fingerprint, primary, subkey, extra] = output.split(/\r?\n/);
  if (extra !== undefined || !/^[A-F0-9]{40}$/.test(fingerprint) ||
      ![primary, subkey].every(key => key && key.length > 1000 && /^[A-Za-z0-9+/]+=*$/.test(key)) ||
      primary.length <= subkey.length) throw new Error('GnuPG did not produce the expected exports.');
  return { fingerprint, primary, subkey, seed: Buffer.from(d, 'base64url').toString('base64'),
    publicKey: Buffer.from(x, 'base64url').toString('base64') };
}

function provision({ fingerprint, subkey, seed, publicKey }) {
  preflight();
  for (const [env, name, value] of [
    ['signing-linux', 'LINUX_SIGNING_PRIVATE_KEY', subkey],
    ['signing-manifest', 'VOICE_RELEASE_SIGNING_KEY', seed],
  ]) {
    run('gh', ['secret', 'set', name, '--repo', repo, '--env', env], value);
    console.log(`Configured ${name} in ${env}.`);
  }
  for (const [name, value] of [['LINUX_SIGNING_KEY', fingerprint], ['VOICE_RELEASE_KEY', publicKey]]) {
    run('gh', ['variable', 'set', name, '--repo', repo, '--body', value]);
    console.log(`${name} = ${value}`);
  }
}

async function main() {
  if (process.argv.length !== 3 || (!check && process.argv[2] !== '--setup')) {
    throw new Error('Use --check to test or --setup for first-time provisioning.');
  }
  preflight();
  if (check) {
    generate();
    console.log('GitHub protections and disposable key generation passed. No credentials saved.');
    return;
  }
  if (process.platform !== 'darwin' || !process.stdin.isTTY) throw new Error('Run interactively on your Mac.');
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    if (await prompt.question(`Type CREATE to set up signing for ${repo}: `) !== 'CREATE') return;
    const keys = generate();
    // Distinguish this pair from a previous import that was cancelled before upload.
    const reference = keys.fingerprint.slice(-8);
    const dir = mkdtempSync(join(tmpdir(), 'voice-signing-'));
    const file = join(dir, 'Voice Call MCP.csv');
    const cleanup = () => rmSync(dir, { recursive: true, force: true });
    process.once('exit', cleanup);
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => process.exit(1));
    prompt.on('SIGINT', () => process.exit(1));
    try {
      chmodSync(dir, 0o700);
      // Reserved .invalid domains prevent autofill on real websites.
      writeFileSync(file, [
        'Title,URL,Username,Password,Notes,OTPAuth',
        `Voice Call MCP - Linux signing,https://linux.voice-call-mcp.invalid,linux-${reference},${keys.primary},OpenPGP base64 ${keys.fingerprint},`,
        `Voice Call MCP - Release manifest,https://manifest.voice-call-mcp.invalid,manifest-${reference},${keys.seed},Ed25519 seed base64. Public key ${keys.publicKey},`,
      ].join('\r\n') + '\r\n', { flag: 'wx', mode: 0o600 });
      console.log('In Apple Passwords choose File → Import Passwords from File. Import the selected CSV.');
      console.log(`On the second device look for linux-${reference} and manifest-${reference}.`);
      run('open', ['-R', file]);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10 * 60 * 1000);
      try {
        const answer = await prompt.question('Confirm both entries on a second device. Type SYNCED within 10 minutes to continue: ',
          { signal: controller.signal });
        if (answer !== 'SYNCED') return;
      } finally { clearTimeout(timeout); }
    } finally {
      cleanup();
      process.off('exit', cleanup);
    }
    provision(keys);
  } finally { prompt.close(); }
}

main().catch(err => {
  console.error(err.name === 'AbortError' ? 'Import timed out. No credentials uploaded.' : err.message);
  process.exitCode = 1;
});
