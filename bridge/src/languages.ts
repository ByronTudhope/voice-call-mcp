const names = new Intl.DisplayNames('en', { type: 'language', fallback: 'none' });

export function languageCode(value: string): string {
  const raw = value.trim();
  if (/^[a-z]{2,3}(-[a-z]{2}|-[0-9]{3})?$/i.test(raw)) {
    const tag = new Intl.Locale(raw);
    if (tag.language && names.of(tag.language) && !['und', 'mul', 'zxx', 'mis'].includes(tag.language)) return tag.baseName;
  }
  throw new Error('Unknown voice language. Use a language code such as en, fr or pt-BR.');
}

export function languagePolicy(env: NodeJS.ProcessEnv) {
  const mode = env.VOICE_LANGUAGE_POLICY?.trim().toLowerCase() || 'all';
  if (!['all', 'allowlist', 'blocklist'].includes(mode)) throw new Error('Invalid VOICE_LANGUAGE_POLICY');
  const list = env.VOICE_LANGUAGES?.trim();
  const languages = new Set(list ? list.split(',').map(v => new Intl.Locale(languageCode(v)).language) : []);
  if (mode !== 'all' && !languages.size) throw new Error('Set VOICE_LANGUAGES for the selected policy.');

  function check(value: string): string {
    const tag = languageCode(value);
    const listed = languages.has(new Intl.Locale(tag).language);
    if ((mode === 'allowlist' && !listed) || (mode === 'blocklist' && listed)) {
      throw new Error(`Voice language ${tag} is not permitted.`);
    }
    return tag;
  }

  const defaults = {
    inbound: check(env.INBOUND_VOICE_LANGUAGE || 'en'),
    outbound: check(env.OUTBOUND_VOICE_LANGUAGE || 'en'),
  };
  function instructions(tag: string): string {
    const rule = mode === 'all' ? '' :
      (mode === 'allowlist' ? 'Speak only these languages' : 'Never speak these languages') +
      ' (including regional variants): ' + [...languages].map(code => names.of(code)).join(', ') + '.';
    return [
      '# Spoken language',
      `Default to ${names.of(tag)} (${tag}). Follow the other speaker's language only when permitted.`,
      rule,
      'If you cannot communicate, ask once in the default language, then offer a permitted handoff or end politely.',
    ].filter(Boolean).join('\n');
  }
  return { defaults, check, instructions };
}
