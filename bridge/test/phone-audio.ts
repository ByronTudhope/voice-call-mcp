import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { tone } from '../src/audio.ts';
import type { SipUA } from './sip-ua.ts';

export async function assertPhoneAudio(
  from: SipUA,
  to: SipUA,
  { host, first, last }: { host: string; first: number; last: number },
  onActive?: () => Promise<void>,
) {
  assert.equal(await from.call(to.user), 200, 'SIP invitation');
  try {
    await wait(450);
    const callee = to.dialog;
    assert.ok(callee?.established, 'both phones answered');
    const a = from.dialog!.rtp;
    const b = callee.rtp;
    for (const stream of [a, b]) {
      const remote = stream.remote;
      assert.equal(remote?.ip, host, 'advertised RTP address');
      assert.ok(remote.port >= first && remote.port <= last, 'advertised RTP port');
    }
    await onActive?.();
    const start = Date.now();
    a.play(tone(400, 1600));
    b.play(tone(1000, 1600));
    await wait(2100);
    const left = a.heard(1000, start).frames;
    const right = b.heard(400, start).frames;
    console.log('Received distinct audio frames', left, right, 'of 80 per phone');
    assert.ok(left >= 55 && right >= 55, 'two-way RTP');
    assert.equal(await from.hangup(), 200);
    await wait(180);
    assert.ok(callee.ended, 'peer received hangup');
  } finally {
    if (from.dialog?.established && !from.dialog.ended) await from.hangup();
  }
}
