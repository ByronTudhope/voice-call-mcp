import fs from 'node:fs';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Ari } from '../ari.ts';
import type { CallManager } from '../calls.ts';
import { config, log } from '../config.ts';
import { maintenanceLocked } from '../maintenance.ts';
import { database, transaction } from '../store.ts';
import { managedPhoneAddress } from '../render-phones.ts';
import { currentPbxGeneration, PhoneSetupError, removePbxGeneration, renderPbxGeneration, selectPbxGeneration } from '../pbx-generation.ts';
import { testPbxAudio } from '../pbx-probe.ts';
import { isPbxExtension, activateAttachedPhoneSettings, clearManagedPbxTransition, incompleteAccounts, loadPhoneSettings, phoneSettings,
  markManagedPbxRemoval, pendingManagedPbxRemoval, readDetachedPbxCredentials, readManagedPbxTransition, recordManagedApplyFailure,
  stageSystem, unlinkedRoutes, withPhoneSettings, writeManagedPbxTransition, type ManagedPbxTransition } from '../system-store.ts';
import { commitPhonePreferences, finishPhoneCredentials, installationSettings, reloadPreferences, settingsView } from './settings.ts';
import { syncPbxExtensions } from './equipment.ts';
import { hasManager, managerStatus, requestManager } from './manager.ts';

const controlUrl = 'http://pbx:8088';
const maintenanceFile = '.update-maintenance';
const lockPrefix = 'voice-managed-pbx/';
const bootId = randomUUID();
const busy = 'A call is in progress. Retry when it ends.';
const unableToCheck = 'Cannot verify that the phone server is idle. Check its connection and retry.';
type PhoneSettings = ReturnType<typeof installationSettings>;
type ManagerAction = 'create-pbx'|'restart-pbx'|'repair-pbx'|'remove-pbx';
type PbxControl = {url:string; user:string; controlPassword:string; mediaPassword:string};
type Progress = {
  action:string; step:string; state:'running'|'failed'|'succeeded'; checkedAt:string; error?:string;
};
let progress: Progress | undefined;
let lastAudioCheck: { render:string; at:string } | undefined;

export const managedInstaller = () => !!process.env.PBX_CONFIG_DIR && hasManager();
export const isManagedPbx = () => managedInstaller() && process.env.PBX_INSTALLATION_MODE === 'managed';
const detachedManagedPbx = () => managedInstaller() && process.env.PBX_INSTALLATION_MODE === 'detached';
const renderId = () => process.env.PBX_RENDER_REVISION || '';
const phoneId = () => process.env.PHONE_SYSTEM_REVISION || '';
const mediaPort = '9099';
const mediaHost = '0.0.0.0';

export type PbxServices = {
  manager: typeof managerStatus;
  send: (action:ManagerAction,body:{address:string})=>Promise<unknown>;
  connect: (target:PbxControl, app:string)=>Ari;
  checkAudio: typeof testPbxAudio;
};

const services: PbxServices = {
  manager:managerStatus,
  send:requestManager,
  connect:(target,app)=>new Ari(target.url,target.user,target.controlPassword,app),
  checkAudio:testPbxAudio,
};

export function pbxStatus(ari:Ari, svc:PbxServices = services) {
  const manager = managedInstaller() ? svc.manager() : undefined;
  const mode = isManagedPbx() ? 'managed' : detachedManagedPbx() ? 'detached' : config.ariPassword ? 'external' : 'none';
  const relayReady = mode!=='managed' || (manager?.connected === true && manager.pbx.state==='running');
  const pending = managedInstaller() && (!!readManagedPbxTransition(config.dataDir) || pendingManagedPbxRemoval(config.dataDir));
  return {
    available:managedInstaller(), managerConnected:manager?.connected === true,
    managerState:manager?.pbx.state ?? 'absent', mode, recoveryPending:pending,
    address:process.env.HOST_LAN_IP || '', suggestedAddress:manager?.address || '', mediaPort:manager?.mediaPort,
    version:mode === 'managed' ? manager?.pbx.version || '' : '',
    connected:ari.connected && relayReady && !ari.revisionMismatch, revisionMismatch:ari.revisionMismatch, revision:phoneId(), renderRevision:renderId(),
    operation:progress, audioCheckedAt:lastAudioCheck?.render === renderId() ? lastAudioCheck.at : undefined,
  };
}

function managedDir() {
  if (!managedInstaller()) throw new PhoneSetupError('A connected installation manager is required for a managed phone server.');
  return process.env.PBX_CONFIG_DIR!;
}

function managerPbx(svc:PbxServices) {
  const manager = svc.manager();
  if (!manager?.connected) throw new PhoneSetupError('Installation manager offline.');
  return manager.pbx;
}

function managedAddress(input?:string) {
  const address = input?.trim() || '';
  if (!managedPhoneAddress(address)) throw new PhoneSetupError('Use a private IPv4 address that your phones can reach.');
  return address;
}

function currentControl(): PbxControl {
  return { url:config.ariUrl,user:config.ariUser,controlPassword:config.ariPassword,mediaPassword:config.mediaPassword };
}

function committedTarget(value:PbxControl = currentControl()): PbxControl {
  return {...value,url:controlUrl};
}

function transitionTarget(value:ManagedPbxTransition): PbxControl {
  return {...value,url:controlUrl};
}

function safeFailure(error:unknown, fallback:string):PhoneSetupError {
  return error instanceof PhoneSetupError ? error : new PhoneSetupError(fallback);
}

function step(message:string) {
  if (progress?.state === 'running') progress = {...progress,step:message,checkedAt:new Date().toISOString()};
}

async function operate<T>(calls:CallManager, action:string, work:()=>Promise<T>):Promise<T> {
  const file = join(config.dataDir,maintenanceFile);
  try {
    const fd = fs.openSync(file,'wx',0o600);
    try { fs.writeFileSync(fd,lockPrefix+bootId); }
    catch (error) { fs.unlinkSync(file); throw error; }
    finally { fs.closeSync(fd); }
  } catch { throw new PhoneSetupError('Another configuration change is in progress. Retry when it finishes.'); }
  progress = {action,step:'Checking active calls',state:'running',checkedAt:new Date().toISOString()};
  try {
    if (!calls.idleForUpdate()) throw new PhoneSetupError(busy);
    const value = await work();
    progress = {action,step:'Finished',state:'succeeded',checkedAt:new Date().toISOString()};
    return value;
  } catch (error) {
    const safe = safeFailure(error,'Could not complete the phone server operation. Check its status and retry.');
    progress = {action,step:progress.step,state:'failed',checkedAt:new Date().toISOString(),error:safe.message};
    throw safe;
  } finally { fs.unlinkSync(file); }
}

async function controlIdle(ari:Ari) {
  const list = await ari.req('GET','/channels').catch(()=>undefined);
  if (!Array.isArray(list)) throw new PhoneSetupError(unableToCheck);
  if (list.length) throw new PhoneSetupError(busy);
}

async function reconfigure(svc:PbxServices, action:ManagerAction, address:string) {
  step(action==='create-pbx' ? 'Preparing and starting Asterisk' : action==='remove-pbx' ? 'Removing the managed phone server' :
    action==='repair-pbx' ? 'Repairing the managed phone server' : 'Restarting Asterisk');
  try { await svc.send(action,{address}); }
  catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (/address already in use|port.{0,40}(?:in use|unavailable|occupied)/i.test(message)) {
      throw new PhoneSetupError('A SIP or audio port is already in use on this computer. Free the port and retry.');
    }
    if (/(?:active|current|in.progress) calls|cannot.*idle|wait for all phone calls/i.test(message)) throw new PhoneSetupError(unableToCheck);
    if (/choose an address assigned|select a local phone address/i.test(message))
      throw new PhoneSetupError('Choose a private IPv4 address assigned to this computer.');
    if (/phone server already exists/i.test(message)) throw new PhoneSetupError('A managed phone server already exists. Use Repair.');
    if (/download|pull image/i.test(message)) throw new PhoneSetupError('The Asterisk image could not be downloaded. Check connectivity and retry.');
    throw new PhoneSetupError('The manager could not '+({
      'create-pbx':'start Asterisk. Check the image download and SIP ports.',
      'restart-pbx':'restart Asterisk. Check the reported service status.',
      'repair-pbx':'repair Asterisk. Check the reported service status.',
      'remove-pbx':'remove Asterisk. Check the reported service status.',
    })[action]);
  }
}

async function verifyRevision(ari:Ari, phoneRevision:string, renderRevision = '', retries = 18) {
  const limit = Date.now() + 8500;
  for (let attempt=0; attempt<retries && Date.now()<limit; attempt++) {
    let installed = false;
    try {
      installed = (!phoneRevision || await ari.globalVariable('VOICE_CALL_REVISION')===phoneRevision) &&
        (!renderRevision || await ari.globalVariable('VOICE_RENDER_REVISION')===renderRevision);
      if (installed) return;
      // Only retry brief startup and reload windows. Existing external
      // installations get an immediate mismatch rather than a long wait.
    } catch { /* Asterisk has not exposed its configuration yet. */ }
    if (attempt+1<retries) await delay(350);
  }
  throw new PhoneSetupError('Asterisk did not confirm the saved phone configuration. Review its status and retry.');
}

async function checkAudio(svc:PbxServices, target:PbxControl, rendering:string) {
  step('Testing internal two-way audio');
  try {
    await svc.checkAudio(svc.connect(target,'voice-call-health'),target.mediaPassword);
    lastAudioCheck = {render:rendering,at:new Date().toISOString()};
  } catch {
    throw new PhoneSetupError('The internal audio check failed. Check the managed media connection and retry.');
  }
}

async function verifyAndReconnect(svc:PbxServices, ari:Ari, target:PbxControl, revision:string, render = '', audio = true) {
  const connection = svc.connect(target,config.ariApp);
  step('Checking the loaded configuration');
  await verifyRevision(connection,revision,render,render ? 18 : 1);
  await controlIdle(connection);
  if (audio) await checkAudio(svc,target,render);
  step('Connecting the bridge to Asterisk');
  const connected = once(ari,'connected',{signal:AbortSignal.timeout(8500)});
  ari.reconnect(connection,revision,render);
  try { await connected; }
  catch { throw new PhoneSetupError('Asterisk loaded the configuration, but the bridge control connection did not open.'); }
}

function selectRuntime(target:PbxControl, settings:PhoneSettings, rendering:string, mode:'managed'|'external') {
  const out:Record<string,string> = {};
  for (const [key,value] of Object.entries(settings.draft.changes)) {
    if (phoneSettings.has(key)) out[key] = value;
  }
  return { ...out,
    ...(settings.env.HOST_LAN_IP ? {HOST_LAN_IP:settings.env.HOST_LAN_IP} : {}),
    ARI_URL:target.url,ARI_USER:target.user,ARI_PASSWORD:target.controlPassword,
    MEDIA_WS_PASSWORD:target.mediaPassword,MEDIA_PORT:mediaPort,MEDIA_LISTEN_HOST:mediaHost,
    PHONE_SYSTEM_REVISION:settings.system.revision,PBX_INSTALLATION_MODE:mode,PBX_RENDER_REVISION:rendering,
  };
}

function saveRuntime(settings:PhoneSettings, runtime:Record<string,string>, useDraft:boolean) {
  withPhoneSettings(database(),config.dataDir,()=>transaction(db=>{
    activateAttachedPhoneSettings(db,phoneId(),settings.system.revision,useDraft && settings.system.pending,runtime);
    if (useDraft) commitPhonePreferences(settings.draft.changes);
  }));
  Object.assign(process.env,runtime);
}

function finishRuntime(useDraft:boolean) {
  reloadPreferences();
  if (useDraft) finishPhoneCredentials();
  return settingsView();
}

function detachManagedRuntime(ari:Ari) {
  const settings = checkedSettings({},false);
  saveRuntime(settings,{
    PBX_INSTALLATION_MODE:'detached',PBX_RENDER_REVISION:renderId(),PHONE_SYSTEM_REVISION:phoneId(),
    ARI_URL:'',ARI_USER:'',ARI_PASSWORD:'',MEDIA_WS_PASSWORD:'',MEDIA_PORT:mediaPort,MEDIA_LISTEN_HOST:mediaHost,
  },false);
  ari.detach();
  return finishRuntime(false);
}

function checkedSettings(overrides:NodeJS.ProcessEnv, draft = true) {
  let settings: PhoneSettings;
  try { settings = installationSettings(overrides,draft); }
  catch (error) {
    throw safeFailure(error,'Review the saved phone server settings before applying them.');
  }
  const {system,env} = settings;
  if (incompleteAccounts(system.data).length || unlinkedRoutes(system.data,env).length)
    throw new PhoneSetupError('Finish configuring the accounts and routing selections before applying.');
  return settings;
}

function renderSettings(directory:string, settings:PhoneSettings) {
  const {system,next,env} = settings;
  return renderPbxGeneration(directory,system.data,system.revision,{
    ...env,
    PSTN_NATIONAL_PREFIX:next.pstnNationalPrefix,PSTN_INTERNATIONAL_PREFIX:next.pstnInternationalPrefix,
    ENABLE_REAL_WORLD_DIALLING:String(next.realWorldDialling),DENIED_PREFIXES_RE:next.deniedPrefixes.map(prefix=>prefix.slice(1)).join('|'),
  });
}

async function reloadManaged(ari:Ari) {
  for (const module of ['res_pjsip.so','pbx_config.so']) await ari.req('PUT','/asterisk/modules/'+module);
}

async function closeManagedAdmission(ari:Ari) {
  await controlIdle(ari);
  try { await ari.setManagedAdmission(false); }
  catch { throw new PhoneSetupError('Could not pause new phone calls through Asterisk.'); }
  try { await controlIdle(ari); }
  catch (error) { await ari.setManagedAdmission(true).catch(()=>undefined); throw error; }
}

function cleanupGeneration(directory:string, rendering:string) {
  try { removePbxGeneration(directory,rendering); }
  catch { log('pbx','Could not remove an obsolete generated phone configuration.'); }
}

// SQLite remains authoritative during recovery. An unapplied generation can
// be replaced by the previous symlink without copying or rewriting secrets.
async function rollbackTransition(ari:Ari, directory:string, candidate:ManagedPbxTransition, svc:PbxServices, restarted:boolean) {
  const previous = candidate.previousRender;
  const before = currentControl();
  const manager = managerPbx(svc);
  const wasServing = candidate.previousState==='running' || candidate.previousState==='unhealthy';
  const current = currentPbxGeneration(directory);
  if (current!==candidate.renderRevision && current!==previous && current!==undefined)
    throw new PhoneSetupError('The managed phone files changed outside this installation. Review Phone server/PBX.');
  const attempted = svc.connect(transitionTarget(candidate),config.ariApp);
  if (manager.state==='running' || manager.state==='unhealthy') await controlIdle(attempted);
  selectPbxGeneration(directory,previous);
  if (previous && wasServing) {
    const prior = svc.connect(committedTarget(before),config.ariApp);
    if (manager.state==='absent' || manager.state==='stopped') {
      await reconfigure(svc,manager.state==='absent'?'create-pbx':'repair-pbx',managedAddress(process.env.HOST_LAN_IP));
    } else if (restarted) {
      await reconfigure(svc,'restart-pbx',managedAddress(process.env.HOST_LAN_IP));
    } else {
      await reloadManaged(prior);
    }
    await verifyAndReconnect(svc,ari,committedTarget(before),phoneId(),previous,false);
    await prior.setManagedAdmission(true);
  } else {
    if (manager.state!=='absent' && manager.state!==candidate.previousState)
      await reconfigure(svc,'remove-pbx',candidate.address);
    if (before.controlPassword && !isManagedPbx()) ari.reconnect(svc.connect(before,config.ariApp),phoneId());
    else ari.stop();
  }
  clearManagedPbxTransition(config.dataDir,candidate.renderRevision);
  cleanupGeneration(directory,candidate.renderRevision);
}

async function deployManaged(calls:CallManager, ari:Ari, address:string, svc:PbxServices,
  operation:'create'|'apply'|'repair', useDraft:boolean) {
  const directory = managedDir();
  const native = managerPbx(svc);
  const before = currentControl();
  const managed = isManagedPbx();
  const detached = detachedManagedPbx();
  const saved = detached ? readDetachedPbxCredentials(config.dataDir) : undefined;
  const target = managed && before.controlPassword && before.mediaPassword ? committedTarget(before) : saved ? committedTarget({...saved,url:controlUrl}) : {
    url:controlUrl,user:'voice-'+randomBytes(12).toString('hex'),controlPassword:randomBytes(32).toString('hex'),
    mediaPassword:randomBytes(32).toString('hex'),
  };
  if (!managed && native.state!=='absent') throw new PhoneSetupError('An unfinished phone server exists. Run Repair before creating another.');
  const current = managed ? svc.connect(committedTarget(before),config.ariApp) : undefined;
  if (!managed && before.controlPassword) await controlIdle(svc.connect(before,config.ariApp));
  if (operation==='apply' && (native.state==='stopped' || native.state==='absent')) {
    throw new PhoneSetupError('Start or repair the managed phone server before applying changes.');
  }

  const overrides:NodeJS.ProcessEnv = {
    HOST_LAN_IP:address,ARI_URL:target.url,ARI_USER:target.user,ARI_PASSWORD:target.controlPassword,
    MEDIA_WS_PASSWORD:target.mediaPassword,MEDIA_PORT:mediaPort,MEDIA_LISTEN_HOST:mediaHost,
  };
  let settings = checkedSettings(overrides,useDraft);
  if (operation==='create' && settings.system.data.extensions.some(isPbxExtension)) {
    // Existing PBX destinations have no accounts on the new server.
    try { syncPbxExtensions([],settings.env); }
    catch { throw new PhoneSetupError('Choose local phones for routing, screening and transfers before switching servers.'); }
    settings = checkedSettings(overrides,true);
  }
  if (!settings.system.revision && operation==='create') {
    // A blank installation still needs a version for the generated startup
    // files. Legacy accounts are adopted only if they were already configured.
    stageSystem(config.dataDir,'','',settings.system.data);
    settings = checkedSettings(overrides,true);
  }
  if (!settings.system.revision) throw new PhoneSetupError('The saved phone configuration is missing.');
  if (useDraft && managed && Object.keys(settings.draft.changes).some(key=>/^ARI_|^MEDIA_/.test(key))) {
    throw new PhoneSetupError('Undo changes to private control and media settings. The installation manager supplies them.');
  }

  let last = currentPbxGeneration(directory);
  const previous = managed || detached ? renderId() || undefined : undefined;
  if (previous && last!==previous && operation!=='repair') {
    throw new PhoneSetupError('Run Repair to restore the active phone configuration first.');
  }
  if (!managed && !detached && last) {
    // The manager has no container and there is no interrupted deployment.
    // Only a generated pointer from a previously removed server can remain.
    selectPbxGeneration(directory);
    cleanupGeneration(directory,last);
    last = undefined;
  }
  const installed = managed ? checkedSettings({},false).system.data : undefined;
  const hasProvider = (p:typeof settings.system.data) => p.extensions.some(e=>!!e.providerId);
  const restart = operation==='repair' || (operation==='apply' && !!installed &&
    (before.url!==target.url || process.env.HOST_LAN_IP!==address || hasProvider(installed)!==hasProvider(settings.system.data)));

  const runtime = selectRuntime(target,settings,'','managed');
  step('Generating phone configuration');
  const rendering = renderSettings(directory,settings);
  runtime.PBX_RENDER_REVISION = rendering;
  const candidate:ManagedPbxTransition = {renderRevision:rendering,previousRender:previous,previousState:native.state,address,
    user:target.user,controlPassword:target.controlPassword,mediaPassword:target.mediaPassword};
  let journaled = false;
  let committed = false;
  let paused = false;
  let switched = false;
  try {
    writeManagedPbxTransition(config.dataDir,candidate);
    journaled = true;
    if (current && native.state!=='absent' && native.state!=='stopped') {
      await closeManagedAdmission(current);
      paused = true;
    }
    if (!calls.idleForUpdate()) throw new PhoneSetupError(busy);
    if (paused) await controlIdle(current!);
    selectPbxGeneration(directory,rendering);
    switched = true;
    if (native.state==='absent') await reconfigure(svc,'create-pbx',address);
    else if (native.state==='stopped') await reconfigure(svc,'repair-pbx',address);
    else if (restart) await reconfigure(svc,operation==='repair'?'repair-pbx':'restart-pbx',address);
    else {
      step('Reloading the phone configuration');
      await reloadManaged(svc.connect(target,config.ariApp));
    }
    await verifyAndReconnect(svc,ari,target,settings.system.revision,rendering);
    step('Saving the verified configuration');
    saveRuntime(settings,runtime,useDraft);
    committed = true;
    const result = finishRuntime(useDraft);
    await ari.setManagedAdmission(true);
    clearManagedPbxTransition(config.dataDir,rendering);
    if (last && last!==rendering) cleanupGeneration(directory,last);
    if (previous && previous!==last) cleanupGeneration(directory,previous);
    return result;
  } catch (error) {
    const durable: NodeJS.ProcessEnv = {DATA_DIR:config.dataDir};
    loadPhoneSettings(durable);
    if (committed || durable.PBX_RENDER_REVISION===rendering) {
      ari.stop();
      Object.assign(process.env,runtime);
      throw new PhoneSetupError('The settings were saved but calls are paused. Run Repair to verify the phone server again.');
    }
    if (useDraft && settings.system.pending) {
      try { recordManagedApplyFailure(config.dataDir,settings.system.revision); }
      catch { log('pbx','Could not record the failed phone configuration attempt.'); }
    }
    try {
      if (switched) await rollbackTransition(ari,directory,candidate,svc,restart);
      else {
        if (paused) await current!.setManagedAdmission(true);
        if (journaled) clearManagedPbxTransition(config.dataDir,rendering);
        cleanupGeneration(directory,rendering);
      }
    } catch {
      throw new PhoneSetupError('Could not confirm the previous phone settings. Calls remain paused. Run Repair after checking the server connection.');
    }
    throw safeFailure(error,'Asterisk could not load the saved phone settings. The previous configuration was restored.');
  }
}

function checkVersion(version:string) {
  const current = settingsView();
  if (version!==current.deploymentVersion) throw new PhoneSetupError('The saved settings changed. Reopen Phone server/PBX to review them.');
  return current;
}

export function createManagedPbx(calls:CallManager, ari:Ari, input:{address:string; confirm?:boolean; version:string}, svc = services) {
  return operate(calls,'Create phone server',async()=>{
    checkVersion(input.version);
    const address = managedAddress(input.address);
    if (config.ariPassword && !isManagedPbx() && !input.confirm)
      throw new PhoneSetupError('Confirm the switch from your existing phone server.');
    if (managerPbx(svc).state==='running' && isManagedPbx())
      throw new PhoneSetupError('A managed phone server is already running. Apply changes or use Repair.');
    await recoverPendingPbx(ari,svc);
    return deployManaged(calls,ari,address,svc,'create',true);
  });
}

export function applyManagedPbx(calls:CallManager, ari:Ari, version:string, svc = services) {
  return operate(calls,'Apply phone configuration',async()=>{
    if (!checkVersion(version).apply) throw new PhoneSetupError('There are no saved phone changes to apply.');
    const settings = checkedSettings({});
    const address = managedAddress(settings.env.HOST_LAN_IP);
    await recoverPendingPbx(ari,svc);
    return deployManaged(calls,ari,address,svc,'apply',true);
  });
}

function externalControl(input:{url:string; user:string; controlPassword:string; mediaPassword:string}) {
  let url: URL | null;
  try { url = new URL(input.url.trim()); } catch { url = null; }
  if (!url || !['http:','https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
      url.pathname!=='/' || ['pbx','pbx.','bridge','bridge.'].includes(url.hostname.toLowerCase()) || url.port==='9099') {
    throw new PhoneSetupError('Enter the existing phone server’s ARI address, including its port, without a path or credentials.');
  }
  const user = input.user.trim();
  if (!/^[A-Za-z0-9_.-]{1,80}$/.test(user) || !input.controlPassword ||
      !/^[\x21-\x7e]{1,160}$/.test(input.controlPassword) || !/^[\x21-\x7e]{1,160}$/.test(input.mediaPassword)) {
    throw new PhoneSetupError('Enter the existing server’s control username, control password and audio password.');
  }
  return {url:url.origin,user,controlPassword:input.controlPassword,mediaPassword:input.mediaPassword};
}

export function connectExternalPbx(calls:CallManager, ari:Ari, input:{
  url:string; address?:string; user:string; controlPassword:string; mediaPassword:string; confirm?:boolean; version:string;
}, svc = services) {
  return operate(calls,'Connect existing phone server',async()=>{
    const directory = managedDir();
    checkVersion(input.version);
    if (config.ariPassword && !input.confirm) throw new PhoneSetupError('Confirm the switch from the current phone server.');
    const native = svc.manager()?.pbx;
    if ((native && native.state!=='absent') || (isManagedPbx() && !native))
      throw new PhoneSetupError('Remove the managed phone server before connecting an existing phone server.');
    await recoverPendingPbx(ari,svc);
    const target = externalControl(input);
    const before = currentControl();
    const previousRendering = isManagedPbx() || detachedManagedPbx() ? renderId() : '';
    if (before.controlPassword && !isManagedPbx()) await controlIdle(svc.connect(before,config.ariApp));
    const address = input.address?.trim();
    if (address && !managedPhoneAddress(address)) throw new PhoneSetupError('Use a private IPv4 address that your phones can reach.');
    const settings = checkedSettings({
      ...(address ? {HOST_LAN_IP:address} : {}),ARI_URL:target.url,ARI_USER:target.user,
      ARI_PASSWORD:target.controlPassword,MEDIA_WS_PASSWORD:target.mediaPassword,MEDIA_LISTEN_HOST:mediaHost,MEDIA_PORT:mediaPort,
    },false);
    if (!settings.system.revision && !readManagedPbxTransition(config.dataDir)) {
      // A legacy external PBX need not use our dialplan. Initialise only the
      // phone settings database and retain a pending equipment draft if any.
      const candidate = installationSettings().system;
      if (!candidate.pending) stageSystem(config.dataDir,'','',null);
    }
    const runtime = selectRuntime(target,settings,'','external');
    try {
      await verifyAndReconnect(svc,ari,target,settings.system.revision,'',false);
      saveRuntime(settings,runtime,false);
    } catch (error) {
      if (before.controlPassword && !isManagedPbx()) ari.reconnect(svc.connect(before,config.ariApp),phoneId());
      else ari.stop();
      throw error;
    }
    try {
      const result = finishRuntime(false);
      if (previousRendering && currentPbxGeneration(directory)===previousRendering) {
        selectPbxGeneration(directory);
        cleanupGeneration(directory,previousRendering);
      }
      return result;
    } catch (error) {
      ari.stop();
      throw error;
    }
  });
}

async function recoverPbx(ari:Ari, svc:PbxServices) {
  const candidate = readManagedPbxTransition(config.dataDir);
  if (!candidate) return;
  const directory = managedDir();
  step('Recovering the previous phone configuration');
  if (isManagedPbx() && renderId()===candidate.renderRevision) {
    if (currentPbxGeneration(directory)!==candidate.renderRevision) {
      throw new PhoneSetupError('The restored phone configuration is unavailable. Check the managed configuration folder.');
    }
    finishRuntime(true);
    await verifyAndReconnect(svc,ari,committedTarget(),phoneId(),renderId());
    await ari.setManagedAdmission(true);
    clearManagedPbxTransition(config.dataDir,candidate.renderRevision);
    if (candidate.previousRender) cleanupGeneration(directory,candidate.previousRender);
    return;
  }
  await rollbackTransition(ari,directory,candidate,svc,true);
}

async function recoverPendingPbx(ari:Ari, svc:PbxServices) {
  if (pendingManagedPbxRemoval(config.dataDir)) {
    const native = managerPbx(svc);
    if (native.state==='absent') {
      detachManagedRuntime(ari);
    } else {
      // The manager did not finish removing the container. Keep the saved
      // server selected and restore admission only to its verified rendering.
      if (native.state==='running' || native.state==='unhealthy') {
        const current = svc.connect(committedTarget(),config.ariApp);
        await verifyRevision(current,phoneId(),renderId(),1);
        await current.setManagedAdmission(true);
      }
      markManagedPbxRemoval(config.dataDir,false);
    }
  }
  if (readManagedPbxTransition(config.dataDir)) await recoverPbx(ari,svc);
}

export function restartManagedPbx(calls:CallManager, ari:Ari, svc = services) {
  return operate(calls,'Restart phone server',async()=>{
    const directory = managedDir();
    if (!isManagedPbx()) throw new PhoneSetupError('Only a managed phone server can be restarted here.');
    await recoverPendingPbx(ari,svc);
    const native = managerPbx(svc);
    if (native.state==='absent') throw new PhoneSetupError('Create or repair the managed phone server first.');
    if (currentPbxGeneration(directory)!==renderId())
      throw new PhoneSetupError('Run Repair to restore the active phone configuration first.');
    const target = committedTarget();
    const current = svc.connect(target,config.ariApp);
    if (native.state!=='stopped') await closeManagedAdmission(current);
    try {
      await reconfigure(svc,'restart-pbx',managedAddress(process.env.HOST_LAN_IP));
      await verifyAndReconnect(svc,ari,target,phoneId(),renderId());
      await ari.setManagedAdmission(true);
    } catch (error) {
      try {
        await verifyAndReconnect(svc,ari,target,phoneId(),renderId(),false);
        await ari.setManagedAdmission(true);
      } catch { /* The matching configuration remains selected, with calls paused until repair. */ }
      throw error;
    }
    return settingsView();
  });
}

export function repairManagedPbx(calls:CallManager, ari:Ari, svc = services) {
  return operate(calls,'Repair phone server',async()=>{
    managedDir();
    const pending = readManagedPbxTransition(config.dataDir) || pendingManagedPbxRemoval(config.dataDir);
    if (pending) await recoverPendingPbx(ari,svc);
    if (!isManagedPbx()) {
      if (pending) return settingsView();
      throw new PhoneSetupError('Only a managed phone server can be repaired here.');
    }
    return deployManaged(calls,ari,managedAddress(process.env.HOST_LAN_IP),svc,'repair',false);
  });
}

export function removeManagedPbx(calls:CallManager, ari:Ari, confirmed:boolean, svc = services) {
  return operate(calls,'Remove phone server',async()=>{
    managedDir();
    if (!isManagedPbx()) throw new PhoneSetupError('Only a managed phone server can be removed here.');
    if (!confirmed) throw new PhoneSetupError('Confirm that you want to remove the managed phone server.');
    await recoverPendingPbx(ari,svc);
    if (detachedManagedPbx()) return settingsView();
    const native = managerPbx(svc);
    const target = committedTarget();
    const current = svc.connect(target,config.ariApp);
    if (native.state==='running' || native.state==='unhealthy') await closeManagedAdmission(current);
    markManagedPbxRemoval(config.dataDir,true);
    try {
      if (native.state!=='absent') await reconfigure(svc,'remove-pbx',managedAddress(process.env.HOST_LAN_IP));
    } catch (error) {
      const after = svc.manager();
      if (after?.connected && after.pbx.state==='absent') return detachManagedRuntime(ari);
      if (after?.connected) {
        try {
          await current.setManagedAdmission(true);
          markManagedPbxRemoval(config.dataDir,false);
        } catch { /* Keep the intent until the manager can confirm the container state. */ }
      }
      throw error;
    }
    return detachManagedRuntime(ari);
  });
}

// Used by manager updates after they have acquired the maintenance lock.
export async function verifyManagedPbx(svc = services) {
  managedDir();
  if (!maintenanceLocked()) throw new PhoneSetupError('Pause configuration changes before checking managed audio.');
  if (!isManagedPbx() || !phoneId() || !renderId()) throw new PhoneSetupError('No managed phone server is configured.');
  const target = committedTarget();
  const ari = svc.connect(target,config.ariApp);
  await verifyRevision(ari,phoneId(),renderId());
  await controlIdle(ari);
  await checkAudio(svc,target,renderId());
  const version = (await ari.info()).system?.version;
  return { revision:phoneId(),renderRevision:renderId(),version:typeof version==='string'?version:'',audioCheckedAt:lastAudioCheck?.at };
}

export function testManagedPbx(calls:CallManager, _ari:Ari, svc = services) {
  return operate(calls,'Test phone server audio',()=>verifyManagedPbx(svc));
}

// The journal is durable across bridge replacement. Remove only this
// component's stale lock; a native update may hold the same maintenance file.
export function startPbxRecovery(calls:CallManager, ari:Ari, svc = services) {
  if (!managedInstaller()) return;
  const file = join(config.dataDir,maintenanceFile);
  if (fs.lstatSync(file,{throwIfNoEntry:false})?.isFile()) {
    const owner = fs.readFileSync(file,'utf8');
    if (owner.startsWith(lockPrefix) && owner!==lockPrefix+bootId) fs.unlinkSync(file);
  }
  if (!readManagedPbxTransition(config.dataDir) && !pendingManagedPbxRemoval(config.dataDir)) return;
  const timer = setInterval(()=>{
    if (!svc.manager()?.connected || !calls.idleForUpdate()) return;
    clearInterval(timer);
    void operate(calls,'Recover phone server',()=>recoverPendingPbx(ari,svc))
      .catch(()=>log('pbx','Automatic recovery could not verify the phone server. Open Phone server/PBX and use Repair.'));
  },1200).unref();
}
