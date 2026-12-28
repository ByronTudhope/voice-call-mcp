import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { goertzel, rms, tone } from './audio.ts';
import type { Ari, AriEvent } from './ari.ts';
import type { MediaConn } from './media.ts';

const probes = new Map<string,{ receive:(connection:MediaConn)=>void; password?:string }>();

export const probeMediaPassword = (callId:string) => probes.get(callId)?.password;

// Only a probe that this process initiated can claim an authenticated media
// connection. Probe audio never reaches a call runtime or the voice provider.
export function routePbxProbe(connection:MediaConn): boolean {
  const probe = probes.get(connection.callId);
  if (!probe) return false;
  probes.delete(connection.callId);
  probe.receive(connection);
  return true;
}

function deadline<T>(promise:Promise<T>, signal:AbortSignal):Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve,reject)=>{
    const aborted = () => reject(signal.reason);
    signal.addEventListener('abort',aborted,{once:true});
    promise.then(resolve,reject).finally(()=>signal.removeEventListener('abort',aborted));
  });
}

export async function testPbxAudio(ari:Ari, password?:string, timeoutMs = 12000):Promise<void> {
  const callId = 'pbx-probe-' + randomUUID();
  const echoId = callId + '-echo';
  const mediaId = callId + '-audio';
  const signal = AbortSignal.timeout(timeoutMs);
  const waiting = new Set([echoId,mediaId]);
  let media: MediaConn | undefined;
  let bridgeId: string | undefined;
  let ready!: () => void;
  const channels = new Promise<void>(resolve=>{ready=resolve;});
  const onEvent = (event:AriEvent) => {
    if (event.type==='StasisStart' && waiting.delete(event.channel?.id) && !waiting.size) ready();
  };
  const connection = new Promise<MediaConn>(resolve=>probes.set(callId,{
    password,receive:conn=>{media=conn; resolve(conn);},
  }));
  ari.on('event',onEvent);
  try {
    const appReady = once(ari,'connected',{signal});
    ari.start();
    await appReady;
    const created = await ari.createBridge(callId);
    if (!created || typeof created.id !== 'string') throw new Error('Could not start the internal audio check.');
    const bridge = String(created.id);
    bridgeId = bridge;
    await ari.originate({ endpoint:'Local/s@voice-call-health/n',appArgs:'probe',callerId:'Voice Calls',timeout:6,channelId:echoId });
    await ari.externalMediaWs({ channelId:mediaId,connection:'media_bridge',callId });
    await deadline(channels,signal);
    await ari.addToBridge(bridge,echoId);
    await ari.addToBridge(bridge,mediaId);
    const conn = await deadline(connection,signal);
    if (!conn.started) await once(conn,'start',{signal});
    const frequency = 760;
    const sent = tone(frequency,280);
    let heard = 0;
    let finish!: () => void;
    const audio = new Promise<void>(resolve=>{finish=resolve;});
    const receive = (data:Buffer) => {
      if (rms(data)>400 && goertzel(data,frequency)>2*goertzel(data,1200) && goertzel(data,frequency)>500) {
        heard += data.length;
        if (heard>=640) finish();
      }
    };
    conn.on('audio',receive);
    const send = () => conn.sendAudio(sent);
    send();
    const interval = setInterval(send,350);
    try { await deadline(audio,signal); }
    finally { clearInterval(interval); conn.off('audio',receive); }
  } finally {
    probes.delete(callId);
    media?.close();
    ari.off('event',onEvent);
    ari.stop();
    await Promise.allSettled([ari.hangup(echoId),ari.hangup(mediaId),bridgeId ? ari.destroyBridge(bridgeId) : undefined]);
  }
}
