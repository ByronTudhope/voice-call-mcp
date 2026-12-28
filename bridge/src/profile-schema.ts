import type { DatabaseSync } from 'node:sqlite';

export function createVoiceLibrary(db:DatabaseSync) {
  db.exec(`
    CREATE TABLE voice_providers(
      id TEXT PRIMARY KEY, name TEXT UNIQUE COLLATE NOCASE NOT NULL, adapter TEXT NOT NULL,
      mode TEXT NOT NULL CHECK(mode IN ('live','mock')), api_key_ref TEXT,
      minute_micros INTEGER NOT NULL CHECK(minute_micros>=0),
      text_item_micros INTEGER NOT NULL CHECK(text_item_micros>=0),
      revision INTEGER NOT NULL DEFAULT 1
    ) STRICT;
    CREATE TABLE voice_presets(
      id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE, provider_id TEXT NOT NULL REFERENCES voice_providers(id),
      model TEXT NOT NULL, voice TEXT NOT NULL, language_hint TEXT NOT NULL, cancel_on_interrupt INTEGER NOT NULL,
      greeting_wait_ms INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1, UNIQUE(provider_id,name)
    ) STRICT;
    CREATE TABLE assistants(
      id TEXT PRIMARY KEY, name TEXT UNIQUE COLLATE NOCASE NOT NULL, preset_id TEXT REFERENCES voice_presets(id),
      agent_id TEXT, event_agent_id TEXT, inbound_language TEXT NOT NULL, outbound_language TEXT NOT NULL,
      languages TEXT NOT NULL CHECK(json_valid(languages)), enabled INTEGER NOT NULL,
      shared INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1
    ) STRICT;
    CREATE UNIQUE INDEX shared_assistant ON assistants(shared) WHERE shared=1;
    CREATE TABLE instructions(
      assistant_id TEXT NOT NULL REFERENCES assistants(id) ON DELETE CASCADE,
      kind TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(assistant_id,kind)
    ) STRICT;
    CREATE TABLE greetings(
      assistant_id TEXT NOT NULL REFERENCES assistants(id) ON DELETE CASCADE, id TEXT NOT NULL,
      direction TEXT NOT NULL, language TEXT NOT NULL, situation TEXT, body TEXT NOT NULL,
      PRIMARY KEY(assistant_id,id)
    ) STRICT;
    CREATE TABLE disclosures(
      assistant_id TEXT PRIMARY KEY REFERENCES assistants(id) ON DELETE CASCADE,
      enabled INTEGER NOT NULL, inbound_text TEXT NOT NULL, outbound_text TEXT NOT NULL
    ) STRICT;
  `);
}
