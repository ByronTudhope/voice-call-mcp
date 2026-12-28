import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { join } from 'node:path';
import type { PhoneSystem } from './phone-system.ts';
import { managedPbxFiles, renderManagedPbx } from './render-phones.ts';

export class PhoneSetupError extends Error {}

const generationName = /^pbx-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const currentLink = 'current';

function checkedGeneration(dir:string, revision:string) {
  if (!generationName.test(revision)) throw new PhoneSetupError('Check the managed phone server configuration.');
  const folder = join(dir,revision);
  const stat = fs.lstatSync(folder,{throwIfNoEntry:false});
  if (!stat?.isDirectory() || (stat.mode & 0o077))
    throw new PhoneSetupError('The saved phone server configuration is missing or its permissions changed.');
  return folder;
}

export function currentPbxGeneration(dir:string) {
  const link = join(dir,currentLink);
  const stat = fs.lstatSync(link,{throwIfNoEntry:false});
  if (!stat) return;
  if (!stat.isSymbolicLink()) throw new PhoneSetupError('Check the active phone server configuration pointer.');
  const revision = fs.readlinkSync(link);
  checkedGeneration(dir,revision);
  return revision;
}

export function selectPbxGeneration(dir:string, revision?:string) {
  const current = join(dir,currentLink);
  const previous = currentPbxGeneration(dir);
  if (previous === revision) return;
  if (!revision) {
    fs.unlinkSync(current);
    return;
  }
  const folder = checkedGeneration(dir,revision);
  for (const name of managedPbxFiles) {
    const stat = fs.lstatSync(join(folder,name),{throwIfNoEntry:false});
    if (!stat?.isFile() || stat.nlink !== 1 || (stat.mode & 0o077)) {
      throw new PhoneSetupError('A managed phone server configuration file is missing or its permissions changed.');
    }
  }
  const temp = join(dir,'.current-'+randomUUID());
  try {
    fs.symlinkSync(revision,temp);
    fs.renameSync(temp,current);
  } finally { fs.rmSync(temp,{force:true}); }
}

// Remove only generated files in an inactive directory we own. In particular,
// an administrator's unrelated file is never included in recursive cleanup.
export function removePbxGeneration(dir:string, revision:string) {
  if (currentPbxGeneration(dir)===revision) return;
  const folder = checkedGeneration(dir,revision);
  for (const name of managedPbxFiles) {
    const file = join(folder,name);
    const stat = fs.lstatSync(file,{throwIfNoEntry:false});
    if (stat?.isFile() && stat.nlink === 1) fs.unlinkSync(file);
  }
  if (!fs.readdirSync(folder).length) fs.rmdirSync(folder);
}

export function renderPbxGeneration(dir:string, system:PhoneSystem, phoneRevision:string, env:NodeJS.ProcessEnv) {
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  if (!fs.lstatSync(dir).isDirectory()) throw new PhoneSetupError('Check the shared phone server configuration folder.');
  const revision = 'pbx-' + randomUUID();
  const folder = join(dir,revision);
  fs.mkdirSync(folder,{mode:0o700});
  try {
    renderManagedPbx(system,folder,phoneRevision,revision,env);
    return revision;
  } catch {
    removePbxGeneration(dir,revision);
    throw new PhoneSetupError('Could not generate phone settings. Check the device address and account fields.');
  }
}
