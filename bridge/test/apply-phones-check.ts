import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';
import { testDataDir } from './test-data.ts';
import type { CallManager } from '../src/calls.ts';

const data = testDataDir();
process.env = {DATA_DIR:data, HOST_LAN_IP:'127.0.0.2', ARI_USER:'demo', ARI_PASSWORD:'synthetic-control', MEDIA_WS_PASSWORD:'synthetic-media'};
const { saveEquipment, settingsView, saveSettings } = await import('../src/admin/settings.ts');
const { applyPhones } = await import('../src/admin/install.ts');
const { Ari } = await import('../src/ari.ts');
const { loadPhoneSettings } = await import('../src/system-store.ts');
const { closeStore } = await import('../src/store.ts');
const calls = {idleForUpdate:()=>true} as CallManager;
const ari = new Ari('http://127.0.0.1:8088','demo','synthetic-control','test');
let installed = '';
ari.reconnect = (_,revision)=> { installed = revision; };
let busy = true, fail = true;
Ari.prototype.req = async (_method,path) => {
  if (path==='/channels') return busy ? [{}] : [];
  if (path==='/asterisk/variable') return {value:fail ? 'old' : settingsView().system.revision};
  assert.match(path,/^\/asterisk\/modules\/(res_pjsip|pbx_config)\.so$/);
};
saveEquipment({action:'saveEquipment',revision:'',collection:'extensions',values:{
  number:'3100',name:'Office',password:'synthetic-phone',owner:false,
  callable:true,providerId:'',username:'',localOnly:false,
}});
const view = saveSettings({HOME_COUNTRY_CODE:'44',HANDOFF_TARGET:'3100'});
const run = ()=>applyPhones(calls,ari,view.deploymentVersion);
await assert.rejects(run,/call is in progress/);
busy = false;
await assert.rejects(run,/did not load/);
assert(!fs.existsSync(join(data,'asterisk','pjsip.conf')));
assert(settingsView().system.pending);
fail = false;
const applied = await run();
assert(!applied.apply);
assert.equal(installed,view.system.revision);
const restart:NodeJS.ProcessEnv = {DATA_DIR:data};
loadPhoneSettings(restart);
assert.equal(restart.PHONE_SYSTEM_REVISION,installed);
assert.equal(restart.HOME_COUNTRY_CODE,'44');
assert(!fs.existsSync(join(data,'.update-maintenance')));
assert(!JSON.stringify(applied).includes('synthetic-'));
closeStore();
console.log('PASS dashboard PBX apply, busy guard, rollback and retry');
