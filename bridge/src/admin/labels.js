// The sections determine both navigation and what can be saved together.
// Advanced controls stay searchable, even when their section is collapsed.
export const sections = {
  identity: ['Names & location','contacts','OWNER_NAME AGENT_NAME OWNER_TIMEZONE HOME_COUNTRY_CODE','AI_CALLER_ID_NAME'],
  voice: ['Voice & languages','activity','GROK_VOICE INBOUND_VOICE_LANGUAGE OUTBOUND_VOICE_LANGUAGE VOICE_LANGUAGES','GROK_LANGUAGE_HINT BARGE_IN_SEND_CANCEL OUTBOUND_GREET_WAIT_MS'],
  greetings: ['Greetings','prompts','VOICE_GREETINGS',''],
  disclosure: ['AI disclosure','lock','DISCLOSURE_GREETING INBOUND_DISCLOSURE_TEXT DISCLOSURE_TEXT',''],
  answering: ['Screening & voicemail','inbound','INBOUND_SCREENING SCREENED_RING_EXTENSION VOICEMAIL_MODE VOICEMAIL_GREETING','VOICEMAIL_RING_SECONDS VOICEMAIL_MAX_SECONDS INBOUND_ANSWER_DELAY_MS'],
  transfer: ['Call transfers','routing','HANDOFF_TARGET HANDOFF_ALLOWED_MODES HANDOFF_INBOUND_MODE HANDOFF_DEFAULT_MODE LIVE_LISTEN_ENABLED','LIVE_LISTEN_TAKEOVER_KEY HANDOFF_CONNECT_TONE HANDOFF_WAIT_AUDIO HANDOFF_RING_SECONDS HANDOFF_BRIEF_MAX_SECONDS HANDOFF_MONITOR_MAX_SECONDS'],
  gateways: ['Gateways','calls','',''],
  extensions: ['Extensions','device','',''],
  providers: ['SIP providers','link','',''],
  assistants: ['Assistants','contacts','',''],
  provider: ['Voice providers','activity','VOICE_PROVIDER GROK_MODE XAI_API_KEY','GROK_MODEL GROK_TOOL_FORMAT XAI_REALTIME_URL MOCK_GROK_URL'],
  dashboard: ['Dashboard','lock','DASHBOARD_DATE_FORMAT DASHBOARD_PASSWORD DASHBOARD_LAN_ENABLED','DASHBOARD_PORT DASHBOARD_ORIGIN'],
  updates: ['Software updates','refresh','UPDATE_TRACK UPDATE_AUTO_INSTALL UPDATE_MAINTENANCE_WINDOW',''],
  phones: ['Server connections','link','HOST_LAN_IP ARI_URL ARI_USER ARI_PASSWORD MEDIA_WS_PASSWORD','MEDIA_LISTEN_HOST MEDIA_PORT AST_CONTAINER PBX_SSH_HOST PBX_SSH_USER'],
};
export const groups = [
  ['Preferences',['identity','voice','greetings','disclosure']],
  ['Calls',['answering','transfer','gateways','extensions','providers']],
  ['Integrations',['assistants','provider']],
  ['System',['dashboard','updates']],
];
export const lineSections = {
  safeguards: ['System-wide limits','clock','MAX_CALL_SECONDS MAX_CONCURRENT_CALLS DENIED_PREFIXES','DEFAULT_CALL_SECONDS RING_TIMEOUT_SECONDS COST_PER_MINUTE_USD COST_PER_TEXT_ITEM_USD'],
  outgoing: ['External calls','outbound','ENABLE_REAL_WORLD_DIALLING MCP_CARRIER_CURRENCY','PSTN_NATIONAL_PREFIX PSTN_INTERNATIONAL_PREFIX'],
  clients: ['Assistant access','link','MCP_TOKEN OPERATOR_QUESTION_TIMEOUT_SECONDS','MCP_LISTEN_HOST MCP_LISTEN_PORT WAIT_DEFAULT_SECONDS WAIT_MAX_SECONDS MAX_CONTEXT_PACK_CHARS CALL_WEBHOOK_TIMEOUT_MS SCREENED_CALL_DEBOUNCE_MS'],
};

export const names = {
  VOICE_PROVIDER:'Voice provider', DASHBOARD_DATE_FORMAT:'Date & time format',
  OWNER_NAME: 'Your name', AGENT_NAME: 'Assistant name', OWNER_TIMEZONE: 'Time zone', HOME_COUNTRY_CODE: 'Home country or region',
  AI_CALLER_ID_NAME: 'Caller name on internal phones', AI_CALLER_ID_NUM: 'Assistant extension',
  GROK_VOICE: 'Speaking voice', INBOUND_VOICE_LANGUAGE: 'Language when answering', OUTBOUND_VOICE_LANGUAGE: 'Language when calling',
  VOICE_LANGUAGE_POLICY: 'Languages the assistant can switch to', VOICE_LANGUAGES: 'Conversation languages',
  GROK_LANGUAGE_HINT: 'Language hint for speech recognition', BARGE_IN_SEND_CANCEL: 'Stop generating speech when interrupted',
  OUTBOUND_GREET_WAIT_MS: 'Wait for a greeting', DISCLOSURE_GREETING: 'Announce AI and transcription',
  DISCLOSURE_TEXT: 'Announcement when calling', INBOUND_DISCLOSURE_TEXT: 'Announcement when answering', VOICE_GREETINGS: 'Custom greetings',
  INBOUND_SCREENING: 'Screen unknown callers', SCREENED_RING_EXTENSION: 'Where to send unknown callers',
  VOICEMAIL_MODE: 'Who answers admitted calls', VOICEMAIL_GREETING: 'Voicemail greeting', VOICEMAIL_RING_SECONDS: 'Ring before voicemail',
  VOICEMAIL_MAX_SECONDS: 'Maximum message length', INBOUND_ANSWER_DELAY_MS: 'Delay before answering',
  HANDOFF_TARGET: 'Ring this phone', HANDOFF_ALLOWED_MODES: 'Transfers an assistant can request', HANDOFF_INBOUND_MODE: 'When answering',
  HANDOFF_DEFAULT_MODE: 'When calling', LIVE_LISTEN_ENABLED: 'Ring me to listen in', LIVE_LISTEN_TAKEOVER_KEY: 'Key to take over',
  HANDOFF_CONNECT_TONE: 'Play a tone when connected', HANDOFF_WAIT_AUDIO: 'What callers hear while waiting',
  HANDOFF_RING_SECONDS: 'Ring for', HANDOFF_BRIEF_MAX_SECONDS: 'Maximum briefing time',
  HANDOFF_MONITOR_MAX_SECONDS: 'Listening time limit', DEFAULT_CALL_SECONDS: 'Initial time limit for internal calls',
  MAX_CALL_SECONDS: 'Maximum time for any call', MAX_CONCURRENT_CALLS: 'Simultaneous calls', RING_TIMEOUT_SECONDS: 'Ring time for internal calls',
  ALLOWED_EXTENSIONS: 'Extensions the assistant can call', DENIED_PREFIXES: 'Blocked number prefixes',
  COST_PER_MINUTE_USD: 'Voice cost per minute (USD)', COST_PER_TEXT_ITEM_USD: 'Cost per text item (USD)',
  DASHBOARD_PASSWORD: 'Dashboard password', DASHBOARD_LAN_ENABLED: 'Allow access on the local network',
  DASHBOARD_PORT: 'Dashboard port', DASHBOARD_ORIGIN: 'Private HTTPS address',
  UPDATE_TRACK: 'Release channel', UPDATE_AUTO_INSTALL: 'Install updates automatically', UPDATE_MAINTENANCE_WINDOW: 'Installation window',
  GROK_MODE: 'Connection mode', XAI_API_KEY: 'xAI API key', GROK_MODEL: 'Voice model', GROK_TOOL_FORMAT: 'Tool message format',
  XAI_REALTIME_URL: 'Live service address', MOCK_GROK_URL: 'Test service address', E2E_ISOLATED: 'Isolated test environment',
  CALL_WEBHOOK_URL: 'Send call events to', CALL_WEBHOOK_SECRET: 'Signing secret', CALL_ENDED_WEBHOOK: 'Send full transcripts after calls',
  CALL_WEBHOOK_AUTH: 'Authentication method', CALL_WEBHOOK_TIMEOUT_MS: 'Delivery timeout', SCREENED_CALL_DEBOUNCE_MS: 'Group repeat missed calls within',
  MCP_TOKEN: 'Assistant access token', MCP_LISTEN_HOST: 'Assistant server address', MCP_LISTEN_PORT: 'Assistant server port',
  WAIT_DEFAULT_SECONDS: 'Wait for an event', WAIT_MAX_SECONDS: 'Maximum wait for an event',
  MAX_CONTEXT_PACK_CHARS: 'Information limit per call (characters)', OPERATOR_QUESTION_TIMEOUT_SECONDS: 'Time to answer a question',
  HOST_LAN_IP: 'Phone server’s local IP address', SIP_1001_PASSWORD: 'Softphone password · 1001',
  SIP_1003_PASSWORD: 'Test phone password · 1003', SIP_1005_PASSWORD: 'Owner phone password · 1005',
  ARI_URL: 'Phone control service address', ARI_USER: 'Phone control username', ARI_PASSWORD: 'Phone control password',
  MEDIA_WS_PASSWORD: 'Audio connection password', MEDIA_LISTEN_HOST: 'Audio server address', MEDIA_PORT: 'Audio server port',
  AST_CONTAINER: 'Phone server container name', COMPOSE_PROJECT_NAME: 'Installation name in Docker',
  PBX_SSH_HOST: 'Remote phone server address', PBX_SSH_USER: 'Remote sign-in username',
  ENABLE_REAL_WORLD_DIALLING: 'Allow calls to external numbers', MCP_GATEWAY_MODE: 'How to choose a line', MCP_GATEWAY: 'Preferred line',
  MCP_GATEWAY_FALLBACK: 'If no price is available', MCP_CARRIER_CURRENCY: 'Carrier currency',
  ANDROID_GW_ENDPOINT: 'Phone system’s outgoing line', GW_DIAL_FORMAT: 'Number format for that line',
  PSTN_NATIONAL_PREFIX: 'Domestic prefix', PSTN_INTERNATIONAL_PREFIX: 'International prefix',
  ANDROID_GW_ENABLED: 'Connect Android and enable external routing', HT813_GW_ENABLED: 'Connect landline adapter',
  ANDROID_GW_USERNAME: 'Android username', ANDROID_GW_PASSWORD: 'Android password',
  HT813_GW_USERNAME: 'Adapter username', HT813_GW_PASSWORD: 'Adapter password',
  SIPERB_ENABLED: 'Connect Siperb', SIPERB_HOST: 'Provider address', SIPERB_SBC_IP: 'Provider routing IP address',
  SIPERB_USERNAME: 'Siperb username', SIPERB_PASSWORD: 'Siperb password', INBOUND_SCHEDULE: 'Answering schedule',
};
for (const line of ['ANDROID','LANDLINE']) {
  for (const [part, name] of Object.entries({
    ENABLED:'Use for outgoing calls', ENDPOINT:'Line identifier', DIAL_FORMAT:'Number format', CALLBACK_NUMBER:'Return phone number',
    ALLOW_COUNTRIES:'Only allow these calling codes', BLOCK_COUNTRIES:'Block these calling codes', RATES:'Price per minute',
  })) names['MCP_' + line + '_' + part] = name;
}
export const hints = {
  OWNER_TIMEZONE: 'Used for answering schedules and missed-call notifications.',
  HOME_COUNTRY_CODE: 'Used to recognise local phone numbers.',
  AI_CALLER_ID_NAME: 'Leave blank to use the assistant name.',
  AI_CALLER_ID_NUM: 'Shown to other extensions on internal calls.',
  VOICE_GREETINGS: 'Choose an opening for each language and situation.',
  DISCLOSURE_GREETING: 'Speak the announcement before the conversation begins.',
  INBOUND_SCREENING: 'Only trusted numbers and expected callers can reach the assistant on external lines.',
  SCREENED_RING_EXTENSION: 'Choose a phone or give the caller a busy signal.',
  VOICEMAIL_MODE: 'Applies when no schedule rule matches. Ringing uses your transfer extension.',
  INBOUND_ANSWER_DELAY_MS: 'Set to 0 to answer immediately.',
  HANDOFF_TARGET: 'Used for transfers, listening in and ringing before voicemail.',
  HANDOFF_ALLOWED_MODES: 'Clear all to turn off transfers and keypad takeover.',
  HANDOFF_INBOUND_MODE: 'How the voice assistant can transfer incoming calls.',
  HANDOFF_DEFAULT_MODE: 'Used when the assistant requests a call without specifying a transfer.',
  LIVE_LISTEN_ENABLED: 'Join assistant calls muted. Press the takeover key to speak if transfers are allowed.',
  ALLOWED_EXTENSIONS: 'Add individual extensions. An asterisk allows every extension.',
  DENIED_PREFIXES: 'External calls to numbers starting with these digits are blocked.',
  DASHBOARD_PASSWORD: 'Use at least 12 characters.',
  DASHBOARD_LAN_ENABLED: 'Requires a password and a private network address. Local HTTP is unencrypted.',
  DASHBOARD_ORIGIN: 'For a private reverse proxy. Include https:// and omit the trailing slash.',
  UPDATE_TRACK: 'Stable is recommended for everyday use. Beta and development include earlier changes.',
  UPDATE_AUTO_INSTALL: 'Requires the scheduled updater on the host. Updates wait until calls have finished.',
  UPDATE_MAINTENANCE_WINDOW: 'Local time on the host. The window can run past midnight.',
  GROK_MODE: 'Test mode uses a local simulator. Live voice requires an API key.',
  E2E_ISOLATED: 'Only for disposable test systems. Never enable this on a working phone system.',
  CALL_WEBHOOK_URL: 'An optional webhook for your automation service. Call events may include private information.',
  CALL_ENDED_WEBHOOK: 'Includes the entire conversation. Only enable for a trusted destination.',
  MCP_TOKEN: 'Use at least 32 characters. Connected apps will need the replacement token.',
  MCP_LISTEN_HOST: 'Keep the local address unless you have secured the connection.',
  AST_CONTAINER: 'For Asterisk running in Docker. Leave blank for a native installation.',
  MAX_CALL_SECONDS: 'Caps the time set on each gateway.',
  MAX_CONCURRENT_CALLS: 'Total across all phones and gateways.',
  DEFAULT_CALL_SECONDS:'Applies when the assistant requests no specific time limit.',
  ENABLE_REAL_WORLD_DIALLING:'Off blocks outgoing calls on every gateway.',
  MCP_GATEWAY: 'Used for fixed routing and to break ties between equal prices.',
  MCP_GATEWAY_FALLBACK: 'Applies only when choosing by price. Leave off to avoid unpriced calls.',
  HT813_GW_ENABLED: 'Connect a Grandstream HT813 adapter to your phone system.',
};
export const choices = {
  true:'On', false:'Off', off:'Off', warm:'Brief me first', cold:'Connect directly', monitored:'Brief me and stay on the call',
  ringback:'Ringing', music:'Hold music', silence:'Silence', all:'Any language', allowlist:'Only selected languages', blocklist:'All except selected languages',
  auto:'Lowest price on a free line', fixed:'Always use the preferred line', hmac:'Sign each request', bearer:'Send an access token',
  e164:'International (+ and country code)', pstn:'Local and international prefixes', mock:'Test voice', live:'Live voice',
};
export function friendlyError(message) {
  if (message.includes('XAI_API_KEY')) return 'Enter your xAI API key before switching to live voice.';
  if (/^Voice language .+ is not permitted/.test(message)) return 'Allow both the answering and calling languages, or change them to match your selection.';
  if (message.includes('VOICE_LANGUAGES')) return 'Select at least one language for this policy.';
  if (message.includes('Overlapping INBOUND_SCHEDULE')) return message.replace('Overlapping INBOUND_SCHEDULE rules:', 'These times overlap —');
  if (message.includes('INBOUND_SCHEDULE')) return 'Check the days, dates and times. Phone routes need a valid extension and 1 to 180 seconds of ringing.';
  if (message.includes('VOICE_GREETINGS')) return 'Each greeting needs a unique short name, a language and an opening line.';
  if (message.includes('UPDATE_MAINTENANCE_WINDOW')) return 'Choose a start and end time for automatic updates.';
  return message.replace(/\b[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+\b/g, key => names[key] || 'setting');
}
