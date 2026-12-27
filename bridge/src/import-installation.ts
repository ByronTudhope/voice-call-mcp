import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { InstallationImportError, installedRevision, snapshotSource } from './import-source.ts';
import { prepareOwnerImport } from './import-data.ts';

const usage = 'Usage: npm run import -- --source PATH [--env FILE] [--dry-run | --target PATH --accept-source-credentials]';

async function main() {
  const { values } = parseArgs({ options: {
    source: { type: 'string' }, env: { type: 'string' }, target: { type: 'string' },
    'dry-run': { type: 'boolean' }, 'accept-source-credentials': { type: 'boolean' },
  } });
  if (!values.source || (!values['dry-run'] && (!values.target || !values['accept-source-credentials']))) {
    throw new InstallationImportError(usage);
  }
  process.umask(0o077);
  const source = fs.realpathSync(values.source);
  if (!fs.statSync(source).isDirectory()) throw new InstallationImportError('The source must be a directory from a stopped installation.');
  let target: string | undefined;
  if (!values['dry-run'] && values.target) {
    const requested = path.resolve(values.target);
    target = path.join(fs.realpathSync(path.dirname(requested)), path.basename(requested));
    if (source === target || source.startsWith(target + path.sep)) throw new InstallationImportError('Choose a different directory for the destination.');
  }
  let staging: string | undefined;
  const cleanup = () => {
    if (staging) fs.rmSync(staging, { recursive: true, force: true });
  };
  const interrupt = () => { cleanup(); process.exit(130); };
  const terminate = () => { cleanup(); process.exit(143); };
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', terminate);
  try {
    staging = fs.mkdtempSync(path.join(target ? path.dirname(target) : os.tmpdir(), '.voice-call-import-'));
    const snapshot = snapshotSource(source, staging, values.env);
    if (target) {
      const existing = fs.lstatSync(target, { throwIfNoEntry: false });
      if (existing && (!existing.isDirectory() || existing.mode & 0o077 || existing.uid !== process.getuid?.())) {
        throw new InstallationImportError('Choose a new or owner-only empty destination directory.');
      }
      if (existing && fs.readdirSync(target).length) {
        const marker = path.join(target, '.source-digest');
        if (fs.lstatSync(marker, { throwIfNoEntry: false })?.isFile() && fs.readFileSync(marker, 'utf8') === snapshot.digest) {
          console.log('This source was already imported. Existing destination edits were retained.');
          const revision = installedRevision(target);
          if (revision) console.log(`Installed phone revision ${revision}`);
          return;
        }
        throw new InstallationImportError('The destination already contains data. Choose an empty directory.');
      }
    }
    const result = await prepareOwnerImport(staging, snapshot.env);
    if (target) {
      fs.writeFileSync(path.join(staging, '.source-digest'), snapshot.digest, { mode: 0o600 });
      fs.renameSync(staging, target);
      staging = undefined;
    }
    console.log(values['dry-run'] ? 'Dry run verified. The source was left unchanged.' : 'Import verified and published.');
    console.log(JSON.stringify(result));
  } finally {
    cleanup();
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
  }
}

try { await main(); }
catch (error) {
  const code = (error as NodeJS.ErrnoException).code;
  console.error(error instanceof InstallationImportError ? error.message : code?.startsWith('ERR_PARSE_ARGS') ? usage :
    'Import could not be verified. Check source format, references, permissions and available disk space.');
  process.exitCode = 1;
}
