import fs from 'node:fs';
import { once } from 'node:events';
import { join } from 'node:path';
import { Ari } from '../ari.ts';
import type { CallManager } from '../calls.ts';
import { config, settingKeys } from '../config.ts';
import { startMediaServer } from '../media.ts';
import { renderPhones } from '../render-phones.ts';
import { PhoneSetupError } from '../pbx-generation.ts';
import { transaction } from '../store.ts';
import { incompleteAccounts, installSystem, phoneSettings, unlinkedRoutes } from '../system-store.ts';
import { clearDraft, draftFile } from './fields.ts';
import { activatePreferences, commitPhonePreferences, installationSettings, settingsView } from './settings.ts';
import { applyManagedPbx, isManagedPbx, managedInstaller } from './pbx.ts';

export { PhoneSetupError };
const busy = 'A call is in progress. Retry when it ends.';

async function checkIdle(ari:Ari) {
  const channels = await ari.req('GET','/channels').catch(() => null);
  if (!Array.isArray(channels)) throw new PhoneSetupError('Cannot reach Asterisk. Check the control address, username and password under Advanced.');
  if (channels.length) throw new PhoneSetupError(busy);
}

async function reload(ari:Ari) {
  for (const name of ['res_pjsip.so','pbx_config.so']) {
    await ari.req('PUT','/asterisk/modules/' + name);
  }
}

// Write only the two managed files. Never accept a path or a command from the browser.
function publish(directory:string, settings:ReturnType<typeof installationSettings>) {
  const {env,system} = settings;
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  if (!fs.lstatSync(directory).isDirectory()) throw new PhoneSetupError('Check the shared Asterisk configuration folder.');
  const temp = fs.mkdtempSync(join(directory,'.apply-'));
  const originals = new Map<string,Buffer|undefined>();
  const restore = () => {
    for (const [file,previous] of originals) {
      if (previous) fs.writeFileSync(file,previous,{mode:0o600});
      else fs.rmSync(file,{force:true});
    }
  };
  try {
    renderPhones(system.data,temp,system.revision,{
      ...env, PSTN_NATIONAL_PREFIX:settings.next.pstnNationalPrefix, PSTN_INTERNATIONAL_PREFIX:settings.next.pstnInternationalPrefix,
      ENABLE_REAL_WORLD_DIALLING:String(settings.next.realWorldDialling),
      DENIED_PREFIXES_RE:settings.next.deniedPrefixes.map(n=>n.slice(1)).join('|'),
    });
    for (const name of ['pjsip.conf','extensions.conf']) {
      const file = join(directory,name);
      const stat = fs.lstatSync(file,{throwIfNoEntry:false});
      if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new PhoneSetupError('Check the shared Asterisk configuration folder.');
      originals.set(file,stat ? fs.readFileSync(file) : undefined);
      fs.renameSync(join(temp,name),file);
    }
    return restore;
  } catch {
    restore();
    throw new PhoneSetupError('Could not write the phone configuration. Check the server IP, accounts and shared Asterisk folder.');
  } finally { fs.rmSync(temp,{recursive:true,force:true}); }
}

export async function applyPhones(calls:CallManager, ari:Ari, version:string) {
  if (isManagedPbx()) return applyManagedPbx(calls,ari,version);
  if (managedInstaller() && !config.ariPassword) {
    throw new PhoneSetupError('Create or connect a phone server before applying saved configuration.');
  }
  const marker = join(config.dataDir,'.update-maintenance');
  try { fs.closeSync(fs.openSync(marker,'wx',0o600)); }
  catch { throw new PhoneSetupError('Another update is running. Retry when it finishes.'); }
  let restore:(()=>void)|undefined;
  let media:ReturnType<typeof startMediaServer>|undefined;
  let server:Ari|undefined;
  try {
    if (!calls.idleForUpdate()) throw new PhoneSetupError(busy);
    const view = settingsView();
    if (version!==view.deploymentVersion || !view.apply) throw new PhoneSetupError('The saved settings changed. Reopen Phone server/PBX to review them.');
    const settings = installationSettings();
    const {draft,env,system,next} = settings;
    if (!system.revision) throw new PhoneSetupError('Add an extension or gateway before applying phone settings.');
    if (incompleteAccounts(system.data).length || unlinkedRoutes(system.data,env).length)
      throw new PhoneSetupError('Finish the incomplete accounts and routing selections below.');
    if (!env.HOST_LAN_IP) throw new PhoneSetupError('Enter the phone server IP address.');
    if (!env.ARI_USER || !next.ariPassword || !next.mediaPassword)
      throw new PhoneSetupError('Enter the phone control username, password and audio password under Advanced.');
    if (next.ariUrl !== config.ariUrl && !draft.changes.ARI_PASSWORD)
      throw new PhoneSetupError('Enter the control password for the new server address.');
    const runtime:Record<string,string> = {PHONE_SYSTEM_REVISION:system.revision};
    for (const [key,value] of Object.entries(draft.changes)) {
      if (phoneSettings.has(key)) runtime[key] = value;
      else if (!settingKeys.has(key) && key!=='XAI_API_KEY')
        throw new PhoneSetupError('Undo unrelated installation changes before applying phone settings.');
    }
    server = new Ari(next.ariUrl,next.ariUser,next.ariPassword,next.ariApp);
    if (config.ariPassword && ari.base !== server.base) await checkIdle(ari);
    await checkIdle(server);
    if (!config.mediaPassword || next.mediaPort!==config.mediaPort || next.mediaHost!==config.mediaHost) {
      media = startMediaServer(next.mediaPort,next.mediaUser,()=>config.mediaPassword,conn=>calls.attachMedia(conn),next.mediaHost);
      try { await once(media,'listening'); }
      catch { throw new PhoneSetupError('Could not open the audio connection. Check the audio address and port.'); }
    }
    if (!calls.idleForUpdate()) throw new PhoneSetupError(busy);
    const shared = !managedInstaller() && process.env.PBX_CONFIG_DIR;
    restore = publish(shared || join(config.dataDir,'asterisk'),settings);
    try {
      await reload(server);
      const loaded = await server.req('GET','/asterisk/variable',{variable:'VOICE_CALL_REVISION'});
      if (loaded?.value!==system.revision) throw new Error();
    } catch {
      throw new PhoneSetupError('Asterisk did not load the saved settings. Check that it reads the shared configuration folder and allows module reloads.');
    }
    if (version!==settingsView().deploymentVersion) throw new PhoneSetupError('Settings changed. Review and retry.');
    transaction(()=>installSystem(config.dataDir,process.env.PHONE_SYSTEM_REVISION || '',current=>{
      if ((current?.revision || process.env.PHONE_SYSTEM_REVISION)!==system.revision) throw new PhoneSetupError('The phone configuration changed. Reopen Settings.');
      commitPhonePreferences(draft.changes);
    },runtime));
    restore = undefined;
    Object.assign(process.env,runtime);
    clearDraft(join(config.dataDir,draftFile));
    const result = activatePreferences();
    if (media) { ari.emit('mediaReady',media); media = undefined; }
    ari.reconnect(server,system.revision);
    return result;
  } catch (error) {
    media?.close();
    if (restore && server) {
      restore();
      try { await reload(server); }
      catch { throw new PhoneSetupError('Asterisk could not confirm the previous settings. Check its connection and retry.'); }
    }
    throw error;
  } finally { fs.unlinkSync(marker); }
}
