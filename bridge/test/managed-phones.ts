// Run on the host with two preconfigured test extensions and a loopback PBX.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { assertPhoneAudio, receivedVoicemailCue } from './phone-audio.ts';
import { SipUA } from './sip-ua.ts';

const password = process.env.VOICE_TEST_SIP_SECRET;
assert.ok(password, 'Set VOICE_TEST_SIP_SECRET to the test phone password');
const host = '127.0.0.1';
const phones = ['3101', '3102'].map(user => new SipUA({ user, password, server: host, port: 5060 }));
const media = { host, first: 10000, last: 10099 };

async function waitForRelease() {
  const input = createInterface({ input: process.stdin, terminal: false });
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting to resume the active call')), 12000);
      input.once('line', () => {
        clearTimeout(timeout);
        resolve();
      });
      input.once('close', () => {
        clearTimeout(timeout);
        reject(new Error('Input closed before the active call resumed'));
      });
      console.log('ACTIVE');
    });
  } finally {
    input.close();
  }
}

try {
  for (const phone of phones) {
    await phone.start();
    assert.equal(await phone.register(), 200, 'SIP registration');
    assert.ok(phone.registeredFor > 0 && phone.registeredFor <= 60, 'Renew before the UDP relay expires');
  }
  await assertPhoneAudio(phones[0], phones[1], media, waitForRelease);
  await assertPhoneAudio(phones[1], phones[0], media);
  assert.equal(await phones[0].call('3199'), 200, 'managed voicemail extension');
  assert.ok(await receivedVoicemailCue(phones[0]), 'managed voicemail greeting, pause and caller tone');
  console.log('Received distinct voicemail tone after the greeting through the host relay');
  await phones[0].hangup();
  for (const phone of phones) assert.equal(await phone.register(0), 200, 'SIP deregistration');
  console.log('PASS managed SIP registration and two-way RTP in both directions');
} finally {
  for (const phone of phones) phone.close();
}
