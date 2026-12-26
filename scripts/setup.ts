import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { Setup } from './setup/core.ts';
import { startWeb } from './setup/web.ts';

const setup = new Setup(path.resolve(import.meta.dirname, '..'));

async function cli() {
  if (!process.stdin.isTTY) throw new Error('Run setup in a terminal or use --web.');
  let silent = false;
  const output = new Writable({ write(chunk, _enc, done) { if (!silent) process.stdout.write(chunk); done(); } });
  const rl = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  async function hidden(prompt: string) {
    process.stdout.write(prompt + ' (hidden) ');
    silent = true;
    try { return await rl.question(''); } finally { silent = false; console.log(); }
  }
  try {
    console.log('Voice Call MCP • Local setup');
    while (true) {
      const state = setup.state();
      console.log('\n' + [state.exists ? 'Settings saved' : 'New install', state.tested ? 'Mock passed' : 'Mock pending',
        state.live ? 'Live voice' : 'Mock voice', state.dialling ? 'Paid dialling switch ON' : 'Paid dialling off'].join(' · '));
      const choice = await rl.question('1 Check prerequisites   2 Configure   3 Isolated mock call   4 Connect   5 Live voice   6 Paid dialling   q Quit\n> ');
      try {
        if (choice === 'q') break;
        if (choice === '1') console.log(await setup.check());
        if (choice === '2') {
          const values = state.values;
          for (const field of state.fields) {
            if (field.platform && field.platform !== values.platform) continue;
            const key = field.key;
            const label = field.label + (field.choices ? ' (' + field.choices.join(' / ') + ')' : '');
            values[key] = field.secret ? await hidden(label + ', blank keeps existing') :
              (await rl.question(label + ' [' + values[key] + '] ')).trim() || values[key];
          }
          if (await rl.question('Save settings and initialise missing secrets? [y/N] ') === 'y') console.log(setup.save(values, state.revision));
        }
        if (choice === '3') {
          console.log('Building the bridge and running an isolated SIP call. This can take several minutes.');
          console.log(await setup.mock());
        }
        if (choice === '4') {
          console.log(state.guide.join('\n'));
          if (await rl.question('Check the running bridge without dialling? [y/N] ') === 'y') console.log(await setup.diagnose());
        }
        if (choice === '5' || choice === '6') {
          if (!state.tested || !state.exists) throw new Error('Save settings and pass the isolated mock call first.');
          const live = choice === '5';
          console.log(live ? 'xAI receives audio and may charge for voice. Paid dialling stays unchanged.'
            : 'Configure a gateway per docs/devices.md first. Carrier charges may apply to MCP and direct owner calls.');
          const phrase = live ? 'ENABLE LIVE VOICE' : 'ENABLE PAID CALLS';
          if (await rl.question('Type ' + phrase + ' to proceed: ') === phrase) {
            console.log(setup.enable(live ? 'live' : 'dialling', phrase, live ? await hidden('xAI API key') : undefined));
          }
        }
      } catch (error) { console.error((error as Error).message); }
    }
  } finally { rl.close(); }
}

if (process.argv[2] === '--web') startWeb(setup, Number(process.argv[3] ?? 8791), url =>
  console.log('Open this private setup link locally. Stop with Ctrl+C.\n' + url));
else await cli();
