# Handoff: putting calls through to you

The voice agent can transfer a call to your phone mid-call. It is off by default.

## Modes

| Mode | What happens |
|---|---|
| `off` | No handoff. The agent isn't given the handoff tools |
| `warm` | The other party is put on hold, your phone rings, the agent briefs you in a sentence or two, then connects you and leaves |
| `cold` | As warm, but you're connected as soon as you answer, with no brief |
| `monitored` | As warm, but the agent stays on the line, muted, and keeps transcribing until the monitoring limit or hangup, whichever comes first |

Set the mode per call with `make_call`'s `handoff` argument. Without it, outbound calls use `HANDOFF_DEFAULT_MODE`
and inbound calls use `HANDOFF_INBOUND_MODE` (both default to `off`). Handoff is never offered when the other party is
the owner.

## Triggers

- **The agent decides**: when you genuinely need to speak to the other party, it calls `handoff_to_owner` with a brief.
- **The operator decides**: the MCP tool `handoff_call(call_id, mode?, brief?)` starts a transfer on an answered call. If the call mode is `off`, supply an explicit `warm`, `cold` or `monitored` mode. Calls with the owner remain ineligible.

## What happens

```mermaid
sequenceDiagram
  participant R as Other party
  participant A as Voice agent
  participant B as Bridge / Asterisk
  participant O as Your phone (HANDOFF_TARGET)
  A->>R: "One moment, I'll put you through"
  B->>R: moved to a hold bridge, music on hold
  B->>O: ring Local/<HANDOFF_TARGET>@from-internal (HANDOFF_RING_SECONDS)
  alt answered
    A->>O: brief (warm / monitored)
    B->>R: joined with you
    B->>O: private connection tone (if enabled)
    Note over A: warm/cold: agent leaves<br/>monitored: agent stays muted, transcribing
  else no answer, busy or unavailable
    B->>R: back to the agent
    A->>R: takes a message (take_message)
    B-->>B: handoff_unanswered webhook + "handoff" event
  end
```

- `HANDOFF_TARGET` (default `1006`, the Siperb app) is dialled through `from-internal`, so dialplan limits such as the
  Siperb call cap apply.
- When you hear a short tone, you’re connected and can speak. Only your phone gets the tone, after any
  private briefing. To turn it off for all transfer modes, set `HANDOFF_CONNECT_TONE=false` in `.env` and
  run `docker compose up -d bridge`. Asterisk generates the tone without a sound file.
- Hold music comes from the default music-on-hold class (`./scripts/get-moh.sh`). Without it, the caller hears silence.
- If the brief reaches `HANDOFF_BRIEF_MAX_SECONDS`, the bridge cuts it short. It confirms the AI is muted in Asterisk before reconnecting the caller. If isolation fails or the owner drops during the private brief, the call ends to protect the conversation. An unanswered ring still returns to the agent.
- Monitored stops listening after `HANDOFF_MONITOR_MAX_SECONDS`; the call itself continues. While monitoring, the
  agent's audio is muted, anything it starts saying is cancelled and its tool calls are ignored. After the brief both
  voices are transcribed as one `caller` stream.
- Once handed off, the call's duration limit no longer applies. The outcome is `handed_off`.

## Progress

`wait_for_call_event` returns `type: "handoff"` events with `handoff_status` `ringing`, `briefing`, `connected`,
`failed` or `unanswered_message`. `get_call_status` and `get_call_result` include `handoff_mode` and `handoff`
(state, times, reason, message).

## Test without calls

`node bridge/test/handoff-check.ts` runs the handoff logic against a fake ARI.
