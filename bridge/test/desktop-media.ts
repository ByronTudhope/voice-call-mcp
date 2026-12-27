// Both phones run on the host. The PBX and relay share an isolated Docker network.
// node bridge/test/desktop-media.ts
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { SipUA } from './sip-ua.ts';
import { tone } from '../src/audio.ts';

const docker = (...args:string[]) => execFileSync('docker', args, {encoding:'utf8',timeout:60000,stdio:['ignore','pipe','pipe']}).trim();
const root=mkdtempSync(join(tmpdir(),'voice-network-'));
const host='127.0.0.1';
const port=5060, first=10000, last=10009;
const network='voice-net-'+randomBytes(8).toString('hex');
let bridge='',netId='',agent:ReturnType<typeof spawn>|undefined;
const source=fileURLToPath(new URL('../../manager',import.meta.url));
const accounts=['3101','3102'].map(user=>({user,password:randomBytes(24).toString('hex')}));
const phones=accounts.map(c=>new SipUA({...c,server:host,port}));
let pbx='';
async function call(from:SipUA,to:SipUA) {
  assert.equal(await from.call(to.user),200,'SIP invitation');
  await wait(450);
  assert.ok(to.dialog?.established,'both phones answered');
  const a=from.dialog!.rtp, b=to.dialog!.rtp;
  for(const s of [a,b]) {
    assert.equal(s.remote?.ip,host);
    assert.ok(s.remote.port>=first && s.remote.port<=last);
  }
  const start=Date.now();
  a.play(tone(400,1600));
  b.play(tone(1000,1600));
  await wait(2100);
  const left=a.heard(1000,start).frames, right=b.heard(400,start).frames;
  console.log('Received distinct audio frames',left,right,'of 80 per phone');
  assert.ok(left>=55 && right>=55,'two-way RTP');
  assert.equal(await from.hangup(),200);
  await wait(180);
  assert.ok(to.dialog.ended,'peer received hangup');
}
try {
  const save=(name:string,body:string)=>writeFileSync(join(root,name+'.conf'),body,{mode:0o600});
  const template=(name:string)=>readFileSync(new URL('../../asterisk/templates/'+name+'.conf.tmpl',import.meta.url),'utf8');
  for(const name of ['modules','asterisk']) save(name,template(name));
  save('rtp',`[general]
rtpstart=${first}
rtpend=${last}
icesupport=no
strictrtp=no
`);
  save('pjsip',`[udp]
type=transport
protocol=udp
bind=0.0.0.0:${port}
external_signaling_address=${host}
local_net=172.16.0.0/12

`+accounts.map(({user,password})=>`[${user}]
type=endpoint
context=test
disallow=all
allow=ulaw
auth=auth-${user}
aors=${user}
direct_media=no
force_rport=yes
rewrite_contact=yes
rtp_symmetric=yes
media_address=${host}
bind_rtp_to_media_address=no

[auth-${user}]
type=auth
auth_type=userpass
username=${user}
password=${password}

[${user}]
type=aor
max_contacts=1
remove_existing=yes
`).join('\n'));
  save('extensions','[test]\n'+accounts.map(({user})=>'exten => '+user+',1,Dial(PJSIP/'+user+',8)').join('\n')+'\n');
  execFileSync('go',['build','-o',join(root,'relay'),'./relay/cmd'],{cwd:source});
  netId=docker('network','create','--internal',network);
  pbx=docker('create','--network',network,'--network-alias','pbx',
    '--entrypoint','/bin/sh','andrius/asterisk:22.12.0_debian-trixie','-ec',
    'mkdir -p /var/lib/asterisk/db && chown -R asterisk:asterisk /etc/asterisk /var/lib/asterisk/db && exec /usr/local/bin/entrypoint.sh /usr/sbin/asterisk -f -U asterisk -p');
  for (const name of ['modules','asterisk','pjsip','extensions','rtp'])
    docker('cp',join(root,name+'.conf'),pbx+':/etc/asterisk/'+name+'.conf');
  docker('start',pbx);
  for(let attempt=0; ; attempt++){
    try { docker('exec',pbx,'asterisk','-rx','core waitfullybooted'); break; }
    catch(e) { if (attempt===30) throw e; await wait(250); }
  }
  bridge=docker('run','--detach','--network',network,process.argv[2] || 'voice-call-mcp:distribution','sleep','240');
  agent=spawn(join(root,'relay'),[bridge],{stdio:['pipe','pipe','inherit']});
  await Promise.race([once(agent.stdout!,'data'),once(agent,'exit').then(()=>{throw Error('UDP relay exited');})]);
  await wait(300);
  for (const phone of phones) {
    await phone.start();
    assert.equal(await phone.register(),200);
  }
  console.log('Registered both host phones');
  await call(phones[0],phones[1]);
  await call(phones[1],phones[0]);
  for (const phone of phones) assert.equal(await phone.register(0),200);
  assert.match(docker('exec',pbx,'asterisk','-rx','core show channels count'),/^0 active channels/m);
  console.log('PASS host to container SIP and two-way RTP, both directions, zero active channels');
} finally {
  for (const phone of phones) phone.close();
  if (agent && agent.exitCode===null) {agent.stdin?.end(); await once(agent,'exit');}
  if (bridge) docker('rm','-fv',bridge);
  rmSync(root,{recursive:true,force:true});
  if(pbx)docker('rm','-fv',pbx);
  if(netId)docker('network','rm',netId);
}
