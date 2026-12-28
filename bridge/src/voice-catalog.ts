// Shared by the host validator, dashboard and realtime adapters. A provider
// can offer its own presets and still accept custom identifiers.
// https://docs.grok.com/developers/model-capabilities/audio/speech-to-speech#available-voices
export const voiceCatalog = {
  xai: {
    name:'xAI · Grok Voice',
    voices:'altair ara atlas aurora carina castor celeste cosmo eve helios helix iris kepler leo liora lumen luna lux naksh orion perseus rex rigel sal sirius ursa zagan zenith'.split(' '),
  },
};
export type VoiceProviderId = keyof typeof voiceCatalog;
export const voiceProviders = Object.entries(voiceCatalog).map(([id,details])=>({id,...details}));
export const isVoiceProvider = (id:string):id is VoiceProviderId => Object.hasOwn(voiceCatalog,id);
