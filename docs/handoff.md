# Handoff: putting calls through to you

The voice agent can transfer a call to your phone mid-call. It is off by default.

## Modes

| Mode | What happens |
|---|---|
| `off` | The voice agent has no handoff tools |
| `warm` | The other party is put on hold, your phone rings, the agent briefs you in a sentence or two, then connects you and leaves |
| `cold` | As warm, but you're connected as soon as you answer, with no brief |
| `monitored` | As warm, but the agent stays on the line, muted, and keeps transcribing until the monitoring limit or hangup, whichever comes first |

Set the mode per call with `make_call`'s `handoff` argument. Without it, outbound calls use `HANDOFF_DEFAULT_MODE`
and inbound calls use `HANDOFF_INBOUND_MODE` (both default to `off`). Handoffs are available on calls with third parties.

## Handoff permissions

Select **Settings → Call transfers → Ring this phone** before enabling transfers, live listening
or ringing before voicemail. With no phone selected, transfers are unavailable. Existing explicit
`HANDOFF_TARGET` values are preserved. If you relied on the old fallback, choose an extension before upgrading.

Set `HANDOFF_ALLOWED_MODES` in `.env` to control which modes the Call Operator may request. Leave it unset to allow
all three modes, or use a comma-separated list such as `warm,monitored`. An explicit mode outside the list is refused.
If you omit `make_call`'s mode and its default is outside the list, the call goes ahead with handoff mode `off`.
If you omit `handoff_call`'s mode, the call's existing mode must be on the list. The voice agent can still use the
configured inbound mode, and the owner can still use the takeover key, when the list includes at least one mode.

Set `HANDOFF_ALLOWED_MODES=off` or give it an empty value to disable transfers from the Call Operator, voice agent
and takeover key. Live listen can still join on mute. Inbound routing before the agent answers, such as ringing the
owner before voicemail, still works.

Run `docker compose up -d bridge` to apply the setting.

## Live listen

Set `LIVE_LISTEN_ENABLED=true` to allow a connected MCP assistant with call-control permission to invite you to an answered call. Ask it to use `listen_call` for that call. The bridge then rings `HANDOFF_TARGET` once.
Choose a private extension that only you answer. Anyone who answers can listen, and can take over when transfers are enabled.
Check the consent rules in your jurisdiction before using this feature.

- Pick up to hear both sides. Your microphone and keypad stay private. Hang up or let the phone ring out
  after `HANDOFF_RING_SECONDS` and the agent carries on.
- Press `*` to join the conversation immediately. Change `LIVE_LISTEN_TAKEOVER_KEY` to a digit or `"#"` if you prefer.
  The agent leaves unless the call uses `monitored` mode, in which case it keeps transcribing on mute.
- When the agent or operator starts a transfer, it uses the same phone, even if it’s still ringing.
  Warm and monitored transfers still give you a private briefing. Cold transfers put you straight through.

Live listen is off by default. The key works with a per-call mode of `off` as long as transfers are enabled.
Calls to the target extension and calls marked as being with the owner skip the extra ring.

## Triggers

- **The agent decides**: when you genuinely need to speak to the other party, it calls `handoff_to_owner` with a brief.
- **The operator decides**: the MCP tool `handoff_call(call_id, mode?, brief?)` starts a transfer on an answered call. If the call mode is `off`, supply an explicitly allowed transfer mode. Calls with the owner remain ineligible.

## Ring on a likely human answer

Set `make_call.handoff_on_human` to `warm` for a private brief or `cold` to connect directly.
The selected mode must be [allowed](#handoff-permissions). The bridge validates it before dialling.
The call's usual agent-initiated `handoff` mode is a separate setting.

The bridge listens silently until the call’s `maximum_duration` limit. It can select an announced operator or
customer-service option from an English keypad menu, up to three selections, and waits through queue
announcements. For intermediate prompts, pass `menu_choices` such as `["English", "reservations"]`.
The bridge matches each label to an announced key in order, then listens for the operator option.
It skips ambiguous or repeated prompts. Use only language or department names, never account
numbers or payment confirmations. The three-key limit includes intermediate prompts.

The owner phone rings once a person seems likely. During this phase live listen and the
opening greeting stay off. The other party hears the configured handoff audio while your phone rings.
If a recording becomes clear while the owner phone is ringing, the bridge
cancels the ring. An opted-in [outbound voicemail](configuration.md#outbound-voicemail) can still leave a
message after a recording cue.

Once the owner answers, a warm handoff puts the caller on hold for the private brief. A cold handoff
connects them directly. If the owner does not answer, the voice agent asks for a callback and collects
a short message. With a callback task and an approved return number, it asks the other party to call
that number. The existing `handoff_unanswered` event carries the message and linked task ID when
available. The agent attempts the owner ring once per call.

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

- `HANDOFF_TARGET` is dialled through `from-internal`, so dialplan limits such as the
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
- After a successful handoff the bridge clears its agent timer. Any PBX or gateway limit can still end the call. The outcome is `handed_off`.

## Progress

`wait_for_call_event` returns `type: "handoff"` events with `handoff_status` `ringing`, `briefing`, `connected`,
`failed` or `unanswered_message`. `get_call_status` and `get_call_result` include `handoff_mode` and `handoff`
(state, times, reason, message).

## Test without calls

`node bridge/test/handoff-check.ts` runs the handoff logic against a fake ARI.
