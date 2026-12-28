import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { Ari } from '../src/ari.ts';
import type { MediaConn } from '../src/media.ts';
import { probeMediaPassword, routePbxProbe, testPbxAudio } from '../src/pbx-probe.ts';

async function run(echo:boolean) {
  const cleaned:string[] = [];
  let probeId = '';
  const media = Object.assign(new EventEmitter(),{
    started:true,callId:'',
    sendAudio(data:Buffer) {
      queueMicrotask(()=>media.emit('audio',echo?data:Buffer.alloc(data.length,0xff)));
    },
    close() { cleaned.push('media'); },
  });
  const ari = Object.assign(new EventEmitter(),{
    start() { queueMicrotask(()=>ari.emit('connected')); },
    stop() { cleaned.push('stop'); },
    createBridge:async()=>({id:'bridge'}),
    originate:async ({endpoint,channelId}:{endpoint:string;channelId:string})=>{
      assert.equal(endpoint,'Local/s@voice-call-health/n');
      ari.emit('event',{type:'StasisStart',channel:{id:channelId}});
    },
    externalMediaWs: async ({channelId,callId,connection}:{channelId:string; callId:string; connection:string})=>{
      assert.equal(connection,'media_bridge');
      probeId = callId;
      assert.equal(probeMediaPassword(probeId),'synthetic-probe-password');
      assert.equal(routePbxProbe({...media,callId:'unknown'} as unknown as MediaConn),false);
      media.callId = callId;
      assert(routePbxProbe(media as unknown as MediaConn));
      ari.emit('event',{type:'StasisStart',channel:{id:channelId}});
    },
    addToBridge:async (bridge:string)=>{assert.equal(bridge,'bridge');},
    hangup:async (channel:string)=>{cleaned.push(channel);},
    destroyBridge:async (bridge:string)=>{cleaned.push(bridge);},
  });
  const probing = testPbxAudio(ari as unknown as Ari,'synthetic-probe-password',80);
  if (echo) await probing;
  else await assert.rejects(probing,{name:'TimeoutError'});
  assert(probeId.startsWith('pbx-probe-'));
  assert.equal(probeMediaPassword(probeId),undefined);
  assert.deepEqual(cleaned.sort(),['bridge','media',probeId+'-audio',probeId+'-echo','stop'].sort());
}

await run(true);
await run(false);
console.log('PASS managed two-way audio probe correlation and cleanup');
