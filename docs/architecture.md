# Architecture

```mermaid
flowchart TB
  subgraph Devices
    SP[Softphone 1001 / device 1005<br/>LAN :5060]
    SB[Siperb app 1006<br/>push + CallKit]
    ATA[Landline ATA ht813-gw<br/>LAN :5070]
    AG[Android gateway android-gw<br/>LAN :5070]
  end
  subgraph Host["Host (Docker, host networking)"]
    AST[Your Asterisk<br/>PJSIP, dialplan, ARI 127.0.0.1:8088]
    BR[Voice Call MCP<br/>media WS 127.0.0.1:9099<br/>MCP 127.0.0.1:8790]
    MOCK[mock-grok 127.0.0.1:8091<br/>optional]
    FS[(data/voice.sqlite<br/>editable prompts and callers)]
  end
  SP <--> AST
  SB <-->|outbound TLS registration<br/>media direct| AST
  ATA <--> AST
  AG <--> AST
  AST <-->|ARI REST + events| BR
  AST -->|chan_websocket, ulaw 8 kHz| BR
  BR <-->|wss realtime, pcmu| XAI[xAI Grok voice API]
  BR -.-> MOCK
  BR --- FS
  AGENT[Grok Bot / MCP client] -->|MCP over a private network| BR
  BR -->|webhooks| AGENT
```

## Components

- **Asterisk** handles SIP devices and trunks, the dialplan, hold music and call bridging. The bridge controls calls
  through **ARI** (Stasis app `grok-bridge`). Audio for the AI leg goes over **chan_websocket**: Asterisk connects to
  the bridge's media websocket (`websocket_client.conf`, client `media_bridge`).
- **The bridge** (`bridge/src`, TypeScript run directly by the [Node runtime in the image](../bridge/Dockerfile)):
  - `calls.ts` coordinates the call lifecycle, voice session and MCP operations. `call-types.ts` defines shared records and runtime state.
  - `screening.ts` routes unknown callers and groups repeated missed calls per gateway.
  - `handoff.ts` manages hold, owner briefing, transfer and monitoring.
  - `playback.ts` handles buffering, playback completion and interruptions.
  - `call-store.ts` persists records, questions and transcripts using the file helpers in `store.ts`.
  - `ari.ts`: ARI REST and event socket.
  - `media.ts`: the chan_websocket media server. `audio.ts`: audio helpers.
  - `grok.ts`: realtime voice client. `mock-grok.ts`: local stand-in server.
  - `mcp.ts`: MCP server (Streamable HTTP, bearer auth) and `/healthz`.
  - `operator.ts`: operator questions and webhooks (call start, missed call, handoff unanswered, call ended). `callers.ts`: trusted callers. `prompt.ts`: base prompt.
  - `config.ts` reads and validates environment variables.
- **The controlling agent** (Grok Bot, or any MCP client) places calls, answers questions and receives webhooks.

## Outbound call

```mermaid
sequenceDiagram
  participant Agent as MCP client
  participant Bridge
  participant Asterisk
  participant Grok as Grok voice API
  participant Callee
  Agent->>Bridge: make_call(destination, objective, confirm=true)
  Bridge-->>Agent: call_id (webhook: call start)
  Bridge->>Asterisk: ARI originate (extension, or PJSIP/<number>@gateway)
  Asterisk->>Callee: ring
  Callee-->>Asterisk: answer
  Bridge->>Asterisk: external media channel (chan_websocket)
  Asterisk->>Bridge: media websocket
  Bridge->>Grok: realtime session with prompt and context
  Grok-->>Bridge: ask_operator(question)
  Bridge-->>Agent: wait_for_question returns
  Agent->>Bridge: answer_question
  Bridge->>Grok: answer, spoken to callee
  Grok-->>Bridge: end_call(summary)
  Agent->>Bridge: get_call_result
```

## Inbound call

1. A call reaches extension `1002`, or `[from-ht813-gw]` / `[from-android-gw]` from a gateway, and enters
   `Stasis(grok-bridge,inbound,<caller id>[,landline|cellular])`.
2. With `INBOUND_SCREENING` enabled, unknown callers on either gateway go to `[screened-ring]` if configured or receive
   `486 Busy`. Rejected calls and calls returned by the dialplan as unanswered produce
   `missed_call_screened`. When a caller hangs up during ringing, the dialplan sends the original channel ID to Stasis via an internal Local channel.
3. For accepted calls the bridge creates the record and fires the call-start webhook at ring time.
4. The bridge rings for `INBOUND_ANSWER_DELAY_MS`, answers, and starts the voice session.

[Voicemail](configuration.md#voicemail) replaces steps 3 and 4. In `unavailable` mode the private
`[voicemail-ring]` context tries the owner extension first. Only a missed call returns to Stasis.
The message timer starts when Asterisk finishes the greeting. With webhooks enabled, the operator receives a notification
after transcription.

## Real-world dialling

Both calling paths require `ENABLE_REAL_WORLD_DIALLING=true`. An installed profile requires an
outgoing gateway. The legacy file layout also requires `ANDROID_GW_ENABLED=true`.

- **Bridge** calls need `confirm=true` and a full `+E.164` number. The bridge checks global blocks,
  then each gateway's permissions, availability and pricing.
- **Owner phones** dial through `[owner-dialout]` on the preferred gateway. Other phones can
  reach internal extensions only.

The managed dialplan counts incoming, outgoing and redirected calls in the same gateway group.
The installed SQLite profile supplies the bridge and renderer with the same revision.
The voice provider opens a new realtime session per call. A separately assigned assistant receives
events through a compatible webhook. Gateway assignment overrides the unassigned-call recipient.
Each connection has its own credentials and transcript permission.

## Data

| Path | Contents |
|---|---|
| `data/voice.sqlite` | Settings, private documents, calls with ordered transcripts, Markdown and operator questions |
| `data/phone-system.sqlite` | Installed and draft phone accounts, private credentials and gateway policies |
| `data/dashboard-pending.sqlite` | Replacement host credentials until applied |
| `data/prompts/` | Initial base prompt and operator rules |
| `prompts/trusted-callers.json` | Initial trusted list before dashboard adoption |
| `asterisk/etc/` | Rendered Asterisk config (contains secrets) |

All of these are git-ignored. Transcripts contain real conversations and have no automatic expiry.
The [store](../bridge/src/store.ts) uses Node's built-in SQLite and an ordered migration list.
Append migrations for new schemas. Each runs under a write transaction and advances `user_version`.
A newer or unrelated database blocks startup. See [upgrade and recovery](setup.md#sqlite-upgrade-and-recovery).
