import { isVoiceProvider, voiceCatalog, type VoiceProviderId } from './voice-catalog.ts';
import { config } from './config.ts';
import { GrokSession } from './grok.ts';

// Adapters expose a shared realtime event stream. The call manager owns
// screening, media and tools. No sessions or conversation state are shared.
export type VoiceSession = Pick<GrokSession,'connect'|'emit'|'on'|'send'|'appendAudio'|'open'|'openedAt'|'closed'|'textItems'|'close'|'seconds'>;
interface Provider {
  label:string;
  create:(label:string)=>VoiceSession;
  connect:(session:VoiceSession)=>Promise<void>;
}

const providers:Record<VoiceProviderId,Provider> = {
  xai:{
    label:voiceCatalog.xai.name,
    create:label => new GrokSession(label),
    connect(session) {
      const live = config.mode === 'live';
      const url = (live ? config.liveUrl : config.mockUrl) + '?model=' + encodeURIComponent(config.model);
      return session.connect(url,live ? config.xaiKey : 'mock-key');
    },
  },
};
export function voiceProvider():Provider {
  if (!isVoiceProvider(config.voiceProvider)) throw new Error('Choose an installed voice provider.');
  return providers[config.voiceProvider];
}
