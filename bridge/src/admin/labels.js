// The sections determine both navigation and what can be saved together.
// Advanced controls stay searchable, even when their section is collapsed.
export const sections = {
  identity: ['Names & location', 'contacts', 'OWNER_NAME AGENT_NAME OWNER_TIMEZONE HOME_COUNTRY_CODE', 'AI_CALLER_ID_NAME AI_CALLER_ID_NUM'],
  voice: ['Voice & language', 'activity', 'GROK_VOICE INBOUND_VOICE_LANGUAGE OUTBOUND_VOICE_LANGUAGE VOICE_LANGUAGE_POLICY VOICE_LANGUAGES', 'GROK_LANGUAGE_HINT BARGE_IN_SEND_CANCEL OUTBOUND_GREET_WAIT_MS'],
  greetings: ['Greetings', 'prompts', 'DISCLOSURE_GREETING VOICE_GREETINGS', 'INBOUND_DISCLOSURE_TEXT DISCLOSURE_TEXT'],
  answering: ['Screening & voicemail', 'inbound', 'INBOUND_SCREENING SCREENED_RING_EXTENSION VOICEMAIL_MODE VOICEMAIL_GREETING', 'VOICEMAIL_RING_SECONDS VOICEMAIL_MAX_SECONDS INBOUND_ANSWER_DELAY_MS'],
  transfer: ['Call transfers', 'routing', 'HANDOFF_TARGET HANDOFF_ALLOWED_MODES HANDOFF_INBOUND_MODE HANDOFF_DEFAULT_MODE LIVE_LISTEN_ENABLED', 'LIVE_LISTEN_TAKEOVER_KEY HANDOFF_CONNECT_TONE HANDOFF_WAIT_AUDIO HANDOFF_RING_SECONDS HANDOFF_BRIEF_MAX_SECONDS HANDOFF_MONITOR_MAX_SECONDS'],
  limits: ['Calling limits', 'clock', 'DEFAULT_CALL_SECONDS MAX_CALL_SECONDS MAX_CONCURRENT_CALLS RING_TIMEOUT_SECONDS', 'ALLOWED_EXTENSIONS DENIED_PREFIXES COST_PER_MINUTE_USD COST_PER_TEXT_ITEM_USD'],
  lines: ['Phone lines', 'device', '', ''],
  dashboard: ['Sign-in & access', 'lock', 'DASHBOARD_PASSWORD DASHBOARD_LAN_ENABLED', 'DASHBOARD_PORT DASHBOARD_ORIGIN'],
  updates: ['Software updates', 'refresh', 'UPDATE_TRACK UPDATE_AUTO_INSTALL UPDATE_MAINTENANCE_WINDOW', ''],
  provider: ['Voice service', 'activity', 'GROK_MODE XAI_API_KEY', 'GROK_MODEL GROK_TOOL_FORMAT XAI_REALTIME_URL MOCK_GROK_URL E2E_ISOLATED'],
  notifications: ['Call notifications', 'bell', 'CALL_WEBHOOK_URL CALL_WEBHOOK_SECRET CALL_ENDED_WEBHOOK', 'CALL_WEBHOOK_AUTH CALL_WEBHOOK_TIMEOUT_MS SCREENED_CALL_DEBOUNCE_MS'],
  clients: ['Assistant connections', 'link', 'MCP_TOKEN OPERATOR_QUESTION_TIMEOUT_SECONDS', 'MCP_LISTEN_HOST MCP_LISTEN_PORT WAIT_DEFAULT_SECONDS WAIT_MAX_SECONDS MAX_CONTEXT_PACK_CHARS'],
  phones: ['Phone system', 'device', 'HOST_LAN_IP SIP_1001_PASSWORD SIP_1003_PASSWORD SIP_1005_PASSWORD', 'ARI_URL ARI_USER ARI_PASSWORD MEDIA_WS_PASSWORD MEDIA_LISTEN_HOST MEDIA_PORT AST_CONTAINER COMPOSE_PROJECT_NAME PBX_SSH_HOST PBX_SSH_USER'],
};

export const lineSections = {
  outgoing: ['Outgoing calls', 'outbound', 'ENABLE_REAL_WORLD_DIALLING MCP_GATEWAY_MODE MCP_GATEWAY MCP_GATEWAY_FALLBACK MCP_CARRIER_CURRENCY', 'ANDROID_GW_ENDPOINT GW_DIAL_FORMAT PSTN_NATIONAL_PREFIX PSTN_INTERNATIONAL_PREFIX'],
  android: ['Android', 'device', 'ANDROID_GW_ENABLED ANDROID_GW_USERNAME ANDROID_GW_PASSWORD MCP_ANDROID_ENABLED MCP_ANDROID_CALLBACK_NUMBER MCP_ANDROID_RATES', 'MCP_ANDROID_ENDPOINT MCP_ANDROID_DIAL_FORMAT MCP_ANDROID_ALLOW_COUNTRIES MCP_ANDROID_BLOCK_COUNTRIES'],
  landline: ['Landline', 'calls', 'HT813_GW_ENABLED HT813_GW_USERNAME HT813_GW_PASSWORD MCP_LANDLINE_ENABLED MCP_LANDLINE_CALLBACK_NUMBER MCP_LANDLINE_RATES', 'MCP_LANDLINE_ENDPOINT MCP_LANDLINE_DIAL_FORMAT MCP_LANDLINE_ALLOW_COUNTRIES MCP_LANDLINE_BLOCK_COUNTRIES'],
  siperb: ['Siperb app', 'device', 'SIPERB_ENABLED SIPERB_USERNAME SIPERB_PASSWORD', 'SIPERB_HOST SIPERB_SBC_IP'],
};

export const names = {
  OWNER_NAME: 'Your name', AGENT_NAME: 'Assistant name', OWNER_TIMEZONE: 'Time zone', HOME_COUNTRY_CODE: 'Home calling code',
  AI_CALLER_ID_NAME: 'Caller name on internal phones', AI_CALLER_ID_NUM: 'Assistant extension',
  GROK_VOICE: 'Speaking voice', INBOUND_VOICE_LANGUAGE: 'Language when answering', OUTBOUND_VOICE_LANGUAGE: 'Language when calling',
  VOICE_LANGUAGE_POLICY: 'Languages the assistant can switch to', VOICE_LANGUAGES: 'Selected languages',
  GROK_LANGUAGE_HINT: 'Language hint for speech recognition', BARGE_IN_SEND_CANCEL: 'Stop generating speech when interrupted',
  OUTBOUND_GREET_WAIT_MS: 'Wait for a greeting (ms)', DISCLOSURE_GREETING: 'Announce AI and transcription',
  DISCLOSURE_TEXT: 'Announcement when calling', INBOUND_DISCLOSURE_TEXT: 'Announcement when answering', VOICE_GREETINGS: 'Custom greetings',
  INBOUND_SCREENING: 'Screen unknown callers', SCREENED_RING_EXTENSION: 'Where to send unknown callers',
  VOICEMAIL_MODE: 'Who answers admitted calls', VOICEMAIL_GREETING: 'Voicemail greeting', VOICEMAIL_RING_SECONDS: 'Ring before voicemail (seconds)',
  VOICEMAIL_MAX_SECONDS: 'Maximum message length (seconds)', INBOUND_ANSWER_DELAY_MS: 'Delay before answering (ms)',
  HANDOFF_TARGET: 'Your phone extension', HANDOFF_ALLOWED_MODES: 'Allowed transfers', HANDOFF_INBOUND_MODE: 'When answering',
  HANDOFF_DEFAULT_MODE: 'When calling', LIVE_LISTEN_ENABLED: 'Ring me to listen in', LIVE_LISTEN_TAKEOVER_KEY: 'Key to take over',
  HANDOFF_CONNECT_TONE: 'Play a tone when connected', HANDOFF_WAIT_AUDIO: 'What callers hear while waiting',
  HANDOFF_RING_SECONDS: 'Ring for (seconds)', HANDOFF_BRIEF_MAX_SECONDS: 'Longest introduction (seconds)',
  HANDOFF_MONITOR_MAX_SECONDS: 'Listening time limit (seconds)', DEFAULT_CALL_SECONDS: 'Usual call length limit (seconds)',
  MAX_CALL_SECONDS: 'Maximum call length (seconds)', MAX_CONCURRENT_CALLS: 'Simultaneous calls', RING_TIMEOUT_SECONDS: 'Wait for an answer (seconds)',
  ALLOWED_EXTENSIONS: 'Extensions the assistant can call', DENIED_PREFIXES: 'Blocked number prefixes',
  COST_PER_MINUTE_USD: 'Voice cost per minute (USD)', COST_PER_TEXT_ITEM_USD: 'Cost per text item (USD)',
  DASHBOARD_PASSWORD: 'Dashboard password', DASHBOARD_LAN_ENABLED: 'Allow access on the local network',
  DASHBOARD_PORT: 'Dashboard port', DASHBOARD_ORIGIN: 'Private HTTPS address',
  UPDATE_TRACK: 'Release channel', UPDATE_AUTO_INSTALL: 'Install updates automatically', UPDATE_MAINTENANCE_WINDOW: 'Installation window',
  GROK_MODE: 'Voice service', XAI_API_KEY: 'xAI API key', GROK_MODEL: 'Voice model', GROK_TOOL_FORMAT: 'Tool message format',
  XAI_REALTIME_URL: 'Live service address', MOCK_GROK_URL: 'Test service address', E2E_ISOLATED: 'Isolated test environment',
  CALL_WEBHOOK_URL: 'Send call events to', CALL_WEBHOOK_SECRET: 'Signing secret', CALL_ENDED_WEBHOOK: 'Send full transcripts after calls',
  CALL_WEBHOOK_AUTH: 'Authentication method', CALL_WEBHOOK_TIMEOUT_MS: 'Delivery timeout (ms)', SCREENED_CALL_DEBOUNCE_MS: 'Group repeat missed calls within (ms)',
  MCP_TOKEN: 'Assistant access token', MCP_LISTEN_HOST: 'Assistant server address', MCP_LISTEN_PORT: 'Assistant server port',
  WAIT_DEFAULT_SECONDS: 'Usual wait for events (seconds)', WAIT_MAX_SECONDS: 'Maximum event wait (seconds)',
  MAX_CONTEXT_PACK_CHARS: 'Information limit per call (characters)', OPERATOR_QUESTION_TIMEOUT_SECONDS: 'Time to answer a question (seconds)',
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
  HOME_COUNTRY_CODE: 'Digits only, such as 44 for the UK. Used to recognise local numbers.',
  AI_CALLER_ID_NAME: 'Leave blank to use the assistant name.',
  AI_CALLER_ID_NUM: 'Shown to other extensions on internal calls.',
  VOICE_GREETINGS: 'Choose an opening for each language and situation.',
  DISCLOSURE_GREETING: 'Speak the announcement before the conversation begins.',
  INBOUND_SCREENING: 'Only trusted numbers and expected callers can reach the assistant on external lines.',
  SCREENED_RING_EXTENSION: 'Enter a phone extension or leave blank for a busy signal.',
  VOICEMAIL_MODE: 'Applies when no schedule rule matches. Ringing uses your transfer extension.',
  INBOUND_ANSWER_DELAY_MS: 'Set to 0 to answer immediately.',
  HANDOFF_TARGET: 'Also used for listening in and ringing before voicemail. Extension 1006 rings the Siperb app.',
  HANDOFF_ALLOWED_MODES: 'Choose none to disable transfers, including keypad takeover.',
  HANDOFF_INBOUND_MODE: 'Transfer permission for incoming calls.',
  HANDOFF_DEFAULT_MODE: 'Used when the caller has not requested a specific transfer mode.',
  LIVE_LISTEN_ENABLED: 'Join assistant calls muted. Press the takeover key to speak if transfers are allowed.',
  ALLOWED_EXTENSIONS: 'Add individual extensions. An asterisk allows every extension.',
  DENIED_PREFIXES: 'External calls to numbers starting with these digits are blocked.',
  DASHBOARD_PASSWORD: 'Use at least 16 characters and a different password from the assistant access token.',
  DASHBOARD_LAN_ENABLED: 'Development and beta only. Local HTTP traffic is unencrypted. Use only on a trusted network.',
  DASHBOARD_ORIGIN: 'For a private reverse proxy. Include https:// and omit the trailing slash.',
  UPDATE_TRACK: 'Stable is recommended for everyday use. Beta and development include earlier changes.',
  UPDATE_AUTO_INSTALL: 'Requires the scheduled updater on the host. Updates wait until calls have finished.',
  UPDATE_MAINTENANCE_WINDOW: 'Local time on the host. The window can run past midnight.',
  GROK_MODE: 'Test mode uses a local simulator. Live voice requires an xAI key and may incur charges.',
  E2E_ISOLATED: 'Only for disposable test systems. Never enable this on a working phone system.',
  CALL_WEBHOOK_URL: 'An optional webhook for your automation service. Call events may include private information.',
  CALL_ENDED_WEBHOOK: 'Includes the entire conversation. Only enable for a trusted destination.',
  MCP_TOKEN: 'Use at least 32 characters. Connected apps will need the replacement token.',
  MCP_LISTEN_HOST: 'Keep the local address unless you have secured the connection.',
  AST_CONTAINER: 'For Asterisk running in Docker. Leave blank for a native installation.',
  COMPOSE_PROJECT_NAME: 'Changing this can create a separate installation.',
  ENABLE_REAL_WORLD_DIALLING: 'External calls can cost money. The Android routing switch must also be on, even for landlines.',
  MCP_GATEWAY: 'Used for fixed routing and to break ties between equal prices.',
  MCP_GATEWAY_FALLBACK: 'Applies only when choosing by price. Leave off to avoid unpriced calls.',
  ANDROID_GW_ENABLED: 'This also controls external routing for the landline. Paid calls need separate permission.',
  HT813_GW_ENABLED: 'Connect a Grandstream HT813 adapter to your phone system.',
};
export const choices = {
  true:'On', false:'Off', off:'Off', warm:'Introduce me first', cold:'Connect directly', monitored:'Introduce me and stay on the call',
  ringback:'Ringing', music:'Hold music', silence:'Silence', all:'Any language', allowlist:'Only selected languages', blocklist:'All except selected languages',
  auto:'Lowest price on a free line', fixed:'Always use the preferred line', hmac:'Sign each request', bearer:'Send an access token',
  e164:'International (+ and country code)', pstn:'Local and international prefixes', mock:'Test voice', live:'Live voice',
};
export function friendlyError(message) {
  if (message.includes('XAI_API_KEY')) return 'Enter your xAI API key before switching to live voice.';
  if (message.includes('VOICE_LANGUAGES')) return 'Select at least one language for this policy.';
  if (message.includes('Overlapping INBOUND_SCHEDULE')) return message.replace('Overlapping INBOUND_SCHEDULE rules:', 'These times overlap —');
  if (message.includes('INBOUND_SCHEDULE')) return 'Check the days, dates and times. Phone routes need a valid extension and 1 to 180 seconds of ringing.';
  if (message.includes('VOICE_GREETINGS')) return 'Each greeting needs a unique short name, a language and an opening line.';
  if (message.includes('UPDATE_MAINTENANCE_WINDOW')) return 'Choose a start and end time for automatic updates.';
  return message.replace(/\b[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+\b/g, key => names[key] || 'setting');
}
