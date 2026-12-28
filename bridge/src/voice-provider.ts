import { isVoiceProvider, voiceCatalog, type VoiceProviderId } from './voice-catalog.ts';
import { config } from './config.ts';
import { GrokSession } from './grok.ts';

// Adapters expose a shared realtime event stream. The call manager owns
// screening, media and tools. No sessions or conversation state are shared.
export type VoiceSession = Pick<GrokSession,'connect'|'emit'|'on'|'send'|'appendAudio'|'open'|'openedAt'|'closed'|'textItems'|'close'|'seconds'>;
type Account = Pick<typeof config,'mode'|'liveUrl'|'mockUrl'|'model'|'xaiKey'|'voiceProvider'>;
interface Provider {
  label:string;
  create:(label:string)=>VoiceSession;
  connect:(session:VoiceSession,account?:Account)=>Promise<void>;
}

const providers:Record<VoiceProviderId,Provider> = {
  xai:{
    label:voiceCatalog.xai.name,
    create:label => new GrokSession(label),
    connect(session, account = config) {
      const live = account.mode === 'live';
      const url = (live ? account.liveUrl : account.mockUrl) + '?model=' + encodeURIComponent(account.model);
      return session.connect(url,live ? account.xaiKey : 'mock-key');
    },
  },
};
export function voiceProvider(account:Account = config):Provider {
  if (!isVoiceProvider(account.voiceProvider)) throw new Error('Choose an installed voice provider.');
  return providers[account.voiceProvider];
}
