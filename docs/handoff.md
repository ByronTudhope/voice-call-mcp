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

## Live listen

Set `LIVE_LISTEN_ENABLED=true` to ring `HANDOFF_TARGET` when the voice agent starts an incoming or outgoing call.
Choose a private extension that only you answer. Anyone who answers can listen and take over.
Check the consent rules in your jurisdiction before using this feature.

- Pick up to hear both sides. Your microphone and keypad stay private. Hang up or let the phone ring out
  after `HANDOFF_RING_SECONDS` and the agent carries on.
- Press `*` to join the conversation immediately. Change `LIVE_LISTEN_TAKEOVER_KEY` to a digit or `"#"` if you prefer.
  The agent leaves unless the call uses `monitored` mode, in which case it keeps transcribing on mute.
- When the agent or operator starts a transfer, it uses the same phone, even if it’s still ringing.
  Warm and monitored transfers still give you a private briefing. Cold transfers put you straight through.

Live listen is off by default. You can use the key even when the agent’s handoff tools are off.
Calls to the target extension and calls marked as being with the owner skip the extra ring.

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
  B->>R: moved to a private bridge with ringback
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
- The other party hears Asterisk's ring tone while you answer and during the private brief.
  Set `HANDOFF_WAIT_AUDIO=music` for [hold music](asterisk.md#hold-music) or `silence` for a quiet wait.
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
