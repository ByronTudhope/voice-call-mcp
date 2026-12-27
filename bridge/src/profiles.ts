// Speaking profiles are independent of SIP registration and notification accounts.
// Only the in-memory call snapshot can resolve a voice key.
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { config } from './config.ts';
import { database, transaction } from './store.ts';
import { languageCode, languagePolicy } from './languages.ts';
import { readGreetings } from './greetings.ts';
import { isVoiceProvider } from './voice-catalog.ts';
import type { PhoneSystem } from './phone-system.ts';

const id = z.string().regex(/^v-[a-f0-9]{16}$/);
const name = z.string().trim().min(1).max(65).regex(/^[^\p{C}]+$/u);
const choice = z.string().trim().regex(/^[\w.-]{1,150}$/);
const price = z.number().finite().min(0).max(1000000);
const account = z.strictObject({
  name, adapter:choice.refine(isVoiceProvider), mode:z.enum(['live','mock']),
  key:z.string().trim().max(2000).regex(/^[\x21-\x7e]*$/).optional(), minute:price, item:price,
});
const preset = z.strictObject({
  name, providerId:id, model:choice, voice:choice, hint:z.string().max(20),
  interrupt:z.boolean(), delay:z.number().min(0).max(120),
});
const guidance = z.object({
  standing:z.string().max(100000), answering:z.string().max(100000), background:z.string().max(100000),
  owner:z.string().max(100000), operator:z.string().max(100000),
});
const profile = z.strictObject({
  name, presetId:z.union([id,z.literal('')]), agentId:z.string().max(65), recipientId:z.string().max(65),
  inbound:z.string().max(20), outbound:z.string().max(20), languages:z.array(z.string().max(20)).max(200),
  shared:z.boolean(), enabled:z.boolean(), disclosure:z.boolean(),
  incomingText:z.string().max(1000), outgoingText:z.string().max(1000),
  greetings:z.array(z.unknown()).max(50), ...guidance.shape,
});
export const libraryEdit = z.strictObject({
  action:z.literal('saveProfile'), collection:z.enum(['accounts','presets','profiles']), id:id.optional(),
  revision:z.int().positive().optional(), remove:z.boolean().optional(), values:z.unknown().optional(),
});
const sections = {accounts:'voice_providers',presets:'voice_presets',profiles:'assistants'};
type Edit = z.infer<typeof libraryEdit>;
type Profile = z.infer<typeof profile> & {id:string;revision:number};
type Preset = z.infer<typeof preset> & {id:string;revision:number};
type Account = Omit<z.infer<typeof account>,'key'> & {id:string;revision:number;hasKey:boolean};

function attachKeys() {
  const db = database();
  if (db.prepare('PRAGMA database_list').all().some(row=>row.name==='voice_keys')) return;
  const file = join(config.dataDir,'voice-keys.sqlite');
  const stat = fs.lstatSync(file,{throwIfNoEntry:false});
  if (stat && (!stat.isFile() || stat.nlink!==1 || stat.mode & 0o077)) throw new Error('Check voice key file permissions.');
  if (!stat) fs.closeSync(fs.openSync(file,'wx',0o600));
  db.prepare('ATTACH DATABASE ? AS voice_keys').run(file);
  db.exec('CREATE TABLE IF NOT EXISTS voice_keys.credentials(id TEXT PRIMARY KEY, account_id TEXT NOT NULL, secret TEXT NOT NULL) STRICT');
}

export function voiceLibrary() {
  const db = database();
  const accounts = db.prepare(`SELECT id,name,adapter,mode,revision,api_key_ref IS NOT NULL AS hasKey,
    minute_micros/1000000.0 AS minute,text_item_micros/1000000.0 AS item FROM voice_providers ORDER BY name`).all()
    .map(r=>({...r,hasKey:!!r.hasKey})) as Account[];
  const presets = db.prepare(`SELECT id,name,revision,provider_id AS providerId,model,voice,language_hint AS hint,
    cancel_on_interrupt AS interrupt,greeting_wait_ms/1000.0 AS delay FROM voice_presets ORDER BY name`).all()
    .map(r=>({...r,interrupt:!!r.interrupt})) as Preset[];
  const profiles = db.prepare(`SELECT a.id,a.name,a.revision,coalesce(preset_id,'') AS presetId,coalesce(agent_id,'') AS agentId,
    coalesce(event_agent_id,'') AS recipientId,inbound_language AS inbound,outbound_language AS outbound,languages,
    shared,a.enabled,d.enabled AS disclosure,d.inbound_text AS incomingText,d.outbound_text AS outgoingText
    FROM assistants a JOIN disclosures d ON d.assistant_id=a.id ORDER BY a.name`).all().map(row=>{
    const instructions = db.prepare('SELECT kind,body FROM instructions WHERE assistant_id=?').all(row.id);
    const greetings = db.prepare('SELECT id,direction,language,body AS text,situation AS "when" FROM greetings WHERE assistant_id=? ORDER BY rowid').all(row.id);
    return {...row,enabled:!!row.enabled,shared:!!row.shared,disclosure:!!row.disclosure,
      languages:JSON.parse(String(row.languages)),greetings,...Object.fromEntries(instructions.map(i=>[i.kind,i.body]))};
  }) as Profile[];
  return {accounts,presets,profiles};
}

function languages(p:Pick<Profile,'inbound'|'outbound'|'languages'>) {
  return languagePolicy({INBOUND_VOICE_LANGUAGE:p.inbound,OUTBOUND_VOICE_LANGUAGE:p.outbound,
    VOICE_LANGUAGE_POLICY:p.languages.length ? 'allowlist':'all',VOICE_LANGUAGES:p.languages.join(',')});
}

export function saveProfile(input:Edit, systems:PhoneSystem[], assigned:string[]) {
  if (input.collection==='accounts') attachKeys();
  transaction(db=>{
    const {collection,values,remove} = input;
    const table = sections[collection];
    const key = input.id || 'v-'+randomBytes(8).toString('hex');
    const prior = db.prepare('SELECT * FROM '+table+' WHERE id=?').get(key);
    if (input.id && (!prior || prior.revision!==input.revision)) throw new Error('This entry changed. Reopen it before saving.');
    if (remove && !prior) throw new Error('This entry no longer exists.');
    const revision = Number(prior?.revision ?? 0)+1;
    const used = assigned.includes(key) || systems.some(s=>s.gateways.some(g=>g.profileId===key));
    if (remove) {
      if (collection==='accounts' && db.prepare('SELECT 1 FROM voice_presets WHERE provider_id=?').get(key))
        throw new Error('Move or remove this account’s presets first.');
      if (collection==='presets' && db.prepare('SELECT 1 FROM assistants WHERE preset_id=?').get(key))
        throw new Error('Choose another voice for the assistants using this preset first.');
      if (collection==='profiles' && (used || prior?.shared)) throw new Error('Reassign this assistant before deleting it.');
      db.prepare('DELETE FROM '+table+' WHERE id=?').run(key);
      if (collection==='accounts') db.prepare('DELETE FROM voice_keys.credentials WHERE account_id=?').run(key);
      return;
    }
    const unique = (label:string,providerId?:string)=>{
      const where = providerId ? ' AND provider_id=?' : '';
      if (db.prepare('SELECT 1 FROM '+table+' WHERE id<>? AND name=?'+where).get(key,label,...(providerId?[providerId]:[])))
        throw new Error('Choose a different name. This one is already in use.');
    };
    if (collection==='accounts') {
      const a = account.parse(values);
      unique(a.name);
      let ref = prior?.adapter === a.adapter ? prior.api_key_ref : null;
      if (a.key || !ref) {
        db.prepare('DELETE FROM voice_keys.credentials WHERE account_id=?').run(key);
        if (a.key) {
          ref = randomUUID();
          db.prepare('INSERT INTO voice_keys.credentials VALUES (?,?,?)').run(ref,key,a.key);
        }
      }
      if (a.mode==='live' && !ref) throw new Error('Add the API key before using this account for live calls.');
      db.prepare(`INSERT INTO voice_providers VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
        name=excluded.name,adapter=excluded.adapter,mode=excluded.mode,api_key_ref=excluded.api_key_ref,
        minute_micros=excluded.minute_micros,text_item_micros=excluded.text_item_micros,revision=excluded.revision`)
        .run(key,a.name,a.adapter,a.mode,ref,Math.round(a.minute*1e6),Math.round(a.item*1e6),revision);
    } else if (collection==='presets') {
      const p = preset.parse(values);
      unique(p.name,p.providerId);
      if (!db.prepare('SELECT 1 FROM voice_providers WHERE id=?').get(p.providerId)) throw new Error('Select a voice account.');
      db.prepare(`INSERT INTO voice_presets VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
        name=excluded.name,provider_id=excluded.provider_id,model=excluded.model,voice=excluded.voice,language_hint=excluded.language_hint,
        cancel_on_interrupt=excluded.cancel_on_interrupt,greeting_wait_ms=excluded.greeting_wait_ms,revision=excluded.revision`)
        .run(key,p.name,p.providerId,p.model,p.voice,languageCode(p.hint),+p.interrupt,Math.round(p.delay*1000),revision);
    } else {
      const p = profile.parse(values);
      unique(p.name);
      languages(p);
      const openings = readGreetings(JSON.stringify(p.greetings));
      if (!p.enabled && (p.shared || used)) throw new Error('Reassign this assistant before turning it off.');
      if (p.presetId && !db.prepare('SELECT 1 FROM voice_presets WHERE id=?').get(p.presetId)) throw new Error('Choose an available voice preset.');
      for (const a of [p.agentId,p.recipientId]) if (a && !systems[0].assistants.some(row=>row.id===a))
        throw new Error('Choose a connected agent.');
      if (p.disclosure && (!p.incomingText.trim() || !p.outgoingText.trim())) throw new Error('Enter both disclosure messages.');
      if (p.shared) db.prepare('UPDATE assistants SET shared=0,revision=revision+1 WHERE shared=1 AND id<>?').run(key);
      db.prepare(`INSERT INTO assistants VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
        name=excluded.name,preset_id=excluded.preset_id,agent_id=excluded.agent_id,event_agent_id=excluded.event_agent_id,
        inbound_language=excluded.inbound_language,outbound_language=excluded.outbound_language,languages=excluded.languages,
        enabled=excluded.enabled,shared=excluded.shared,revision=excluded.revision`)
        .run(key,p.name,p.presetId||null,p.agentId||null,p.recipientId||null,p.inbound,p.outbound,JSON.stringify(p.languages),+p.enabled,+p.shared,revision);
      db.prepare('INSERT OR REPLACE INTO disclosures VALUES (?,?,?,?)').run(key,+p.disclosure,p.incomingText,p.outgoingText);
      db.prepare('DELETE FROM greetings WHERE assistant_id=?').run(key);
      for (const g of openings) db.prepare('INSERT INTO greetings VALUES (?,?,?,?,?,?)').run(key,g.id,g.direction,g.language,g.when||'',g.text);
      for (const [kind,body] of Object.entries(guidance.parse(p))) db.prepare('INSERT OR REPLACE INTO instructions VALUES (?,?,?)').run(key,kind,body);
    }
  });
}

export function selectedProfile(system:PhoneSystem|undefined,line?:string,override?:string) {
  const selected = override || system?.gateways.find(g=>g.id===line)?.profileId;
  const db = database();
  const profile = db.prepare('SELECT id,name FROM assistants WHERE enabled=1 AND '+(selected?'id=?':'shared=1')).get(...(selected?[selected]:[]));
  if (selected && !profile) throw new Error('Select an enabled assistant for this route.');
  return profile && {id:String(profile.id),name:String(profile.name)};
}

// Never copy this snapshot to a call record or return it through an API.
export function resolveSpeech(line?:string,override?:string) {
  const selected = selectedProfile(config.system,line,override);
  if (!selected) return;
  const library = voiceLibrary();
  const p = library.profiles.find(a=>a.id===selected.id)!;
  const preset = library.presets.find(v=>v.id===p.presetId);
  const account = library.accounts.find(a=>a.id===preset?.providerId);
  let xaiKey = '';
  if (account?.mode==='live') {
    attachKeys();
    const row = database().prepare(`SELECT secret FROM voice_keys.credentials c JOIN voice_providers v
      ON v.api_key_ref=c.id AND v.id=c.account_id WHERE v.id=?`).get(account.id);
    if (!row) throw new Error('Add the API key for the selected voice account.');
    xaiKey = String(row.secret);
  }
  return {
    profile:p, agentName:p.name, languages:languages(p), greetings:readGreetings(JSON.stringify(p.greetings)),
    disclosureGreeting:p.disclosure,inboundDisclosure:p.incomingText,disclosure:p.outgoingText,
    voiceProvider:account?.adapter ?? config.voiceProvider, mode:account?.mode ?? config.mode,
    model:preset?.model ?? config.model,voice:preset?.voice ?? config.voice,languageHint:preset?.hint ?? config.languageHint,
    bargeInCancel:preset?.interrupt ?? config.bargeInCancel,outboundGreetWaitMs:preset ? preset.delay*1000 : config.outboundGreetWaitMs,
    costPerMinute:account?.minute ?? config.costPerMinute,costPerTextItem:account?.item ?? config.costPerTextItem,
    xaiKey:account ? xaiKey : config.xaiKey,
    // A new account's credential must never follow a legacy endpoint override.
    liveUrl:account ? 'wss://api.x.ai/v1/realtime' : config.liveUrl,mockUrl:config.mockUrl,
  };
}
export type Speech = NonNullable<ReturnType<typeof resolveSpeech>>;
