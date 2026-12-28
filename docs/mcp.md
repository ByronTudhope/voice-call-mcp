# MCP tools and webhooks

Endpoint: `POST http://127.0.0.1:8790/mcp`, Streamable HTTP (stateless), header `Authorization: Bearer <client-token>`.
`GET /healthz` returns `{"ok": true, ...}` without auth.
Clients that can only run a local stdio program use the [stdio wrapper](setup.md#stdio-clients-claude-desktop), which
forwards to this endpoint.

Open **Settings → Assistants → Agent connections**, add an agent, then expand **MCP access**
to issue a token. A connection can also receive webhook notifications independently.
Select the actions the client needs and copy the token when it appears. The server lists and runs only tools granted
to that client. Placing a call still requires explicit approval and `confirm=true`.
Revoke a token from the same page to end access immediately. Existing `MCP_TOKEN` installations
retain access as **Existing MCP token** until you revoke that client.
Set limits for event waits, operator replies and context on the agent record. Blank limits follow
the system defaults. The system limits cap all agents.

The tool descriptions the server sends are the authoritative reference; this page summarises them.

## Calls

| Tool | Arguments | What it does |
|---|---|---|
| `make_call` | `destination`, `objective`, `confirm`, optional `instructions`, `conversation_context`, `context_pack`, `contact`, `callee_is_owner`, `maximum_duration`, `language`, `greeting_id`, `handoff`, `handoff_on_human`, `menu_choices`, `callback`, `outbound_voicemail` | Places a call. `confirm` must be `true`, and only after the user approved this call. `destination` is an allowed extension or, with real-world dialling on, a `+E.164` number. Returns `call_id` and the [gateway](configuration.md#mcp-gateway-policy) for real-world calls |
| `list_callbacks` | none | Numbers, task IDs, claim and status. Times are Unix milliseconds. Excludes private task details |
| `close_callback` | `task_id`, `status` | With owner approval, mark a task `completed` or `cancelled`. Stops any active AI session using its details |
| `get_call_status` | `call_id` | Status (`queued`, `ringing`, `answered`, `completed`, `failed`, `busy`, `no_answer`, `rejected`), timings, `end_reason`, handoff state |
| `get_call_transcript` | `call_id`, optional `since_index` | Transcript so far. Roles: `assistant`, `caller`, `operator`, `dtmf_in`, `dtmf_out`, `event` |
| `update_call_context` | `call_id`, optional `instructions`, `additional_context`, `language`, `greeting_id`, `mode` (`session`, `inject`, `both`), `respond_now` | Steers an active call |
| `handoff_call` | `call_id`, optional `mode`, `brief` | Puts an answered call through to the owner now. The call's mode is used if omitted and allowed. Available when at least one [handoff mode is allowed](handoff.md#handoff-permissions) |
| `say` | `call_id`, `text`, optional `interrupt`, `interruptible` | Makes the voice agent speak exactly `text` (see below) |
| `send_dtmf` | `call_id`, `digits` | Presses keys (0-9, `*`, `#`) |
| `hang_up` | `call_id` | Ends an active or ringing call |
| `get_call_result` | `call_id` | Outcome, summary, transcript, duration, estimated cost, follow-ups |
| `list_calls` | optional `limit` | Recent calls, newest first, including screened gateway calls |
| `get_call_context` | `call_id` | Call details, instructions and its private context pack |

For gateway calls `make_call` returns `gateway`, `carrier_rate` (currency, prefix and per_minute)
and `gateway_reason`. The reason is `fixed`, `lowest_rate`, `primary_tie` or `unpriced_fallback`.
See [automatic gateway selection](configuration.md#automatic-gateway-selection). Check the PBX after
a lost dial response before requesting another call.

`get_call_result` keeps voice AI usage in `estimated_cost_usd`. Outbound gateway calls also include
`gateway` and a separate [carrier estimate](configuration.md#carrier-rates) in `carrier` with `currency`,
`prefix`, `per_minute`, `connected_seconds` and `estimated_cost`. Missing prices return a null prefix,
rate and total. Free rates return zero. Older calls without a saved rate snapshot omit `carrier`.

### Fields of `make_call`

- `objective`: what the call should achieve.
- `instructions`: how the agent should behave.
- `conversation_context`: background the agent may use.
- `context_pack`: reference for this call. The combined length of `conversation_context` and `context_pack` cannot exceed `MAX_CONTEXT_PACK_CHARS`. A configured call-start webhook receives the pack. Include only what the
  objective needs.
- `contact`: approved contact details the agent may give, one item at a time, only when asked.
- `callee_is_owner`: `true` only when calling the owner. This includes the standing profile in the voice session. The flag cannot verify who answers.
- `maximum_duration`: seconds. Omit it to use the line's starting duration or `DEFAULT_CALL_SECONDS`. Pass `0` to remove the per-call limit. The lower positive limit from the installation and outgoing line still applies. The bridge timer ends at a successful handoff.
- `greeting_id`: choose a [saved opening](configuration.md#greeting-scripts) for the call's direction and language.
  Use `update_call_context` before the voice session starts to select it on an incoming call.
- `language`: override the spoken language for this call, e.g. `es-MX`. Use `update_call_context` with `language`
  to change either an incoming or outgoing call. The bridge rejects disallowed selections and instructs
  the model to switch only within policy. Model speech is best effort. Exact scripts, disclosures and
  `say` are spoken as written, so supply them in a permitted language.
- Set `handoff` to `off` or a mode allowed by `HANDOFF_ALLOWED_MODES`. The default is `HANDOFF_DEFAULT_MODE` when allowed, otherwise `off`.
- Set `handoff_on_human` to an allowed `warm` or `cold` mode to [ring the owner only after a likely
  human answer](handoff.md#ring-on-a-likely-human-answer). A missed owner ring keeps an unfinished
  `callback` task open under its original expiry rules.

- Set `outbound_voicemail` to an object with the approved `name` (up to 64 characters), `reason` (up to
  180 characters) and optional E.164 `callback_number`. Supply a `callback` task too. The selected line's
  [return number](configuration.md#outbound-voicemail) is used when no number is supplied. The bridge
  uses these approved fields for the recording and keeps the call context out of the message.

- `callback`: optional [return-call task](#return-call-tasks) for the exact number dialled.

### `listen_call`

With live listening enabled and `calls:control` permission, pass `call_id` and `confirm: true` after the owner asks to listen to that answered call. The configured phone rings once and joins muted if answered. The voice conversation continues. When a call is assigned to a connected agent, only that agent can request listening. See [live listen](handoff.md#live-listen).

### Return-call tasks

**Expected calls** in the dashboard can also be created manually for a number or a contact.
Those requests can omit the matching phrase. A callback created by `make_call` always needs its
original number and a matching phrase, including after an administrator edits it.

Use `callback` only with explicit approval. For example, include this object in `make_call` for a restaurant
that may call back about a dinner booking.

```json
{
  "callback": {
    "purpose": "dinner booking",
    "permitted_actions": ["Change the time of the existing reservation"],
    "constraints": "Friday between 6 and 7 pm only. No fees or changes to party size.",
    "context": "Table for two",
    "progress": "Waiting for an available time",
    "expires_in_hours": 72
  }
}
```

The task ID is the originating call ID. The original objective and the supplied callback details can reach
a future voice session. The original context pack, operator messages, contact details and transcript stay
separate. Give only the minimum needed. The permitted actions and constraints guide the voice model.
Use operator approval for decisions requiring independent verification.

After an unfinished outgoing call ends, an exact normalised number match can pass screening until the
deadline. This grants no trust or owner privileges. The default window is 72 hours. Voicemail never
loads a task. The agent asks neutrally what the call concerns. Its `confirm_callback` tool checks the
caller's most recent transcribed utterance for exactly one matching `purpose` phrase, ignoring case and
punctuation. Choose a distinctive phrase the caller can say naturally. If ambiguous, the agent asks
for clarification without disclosing candidates. Caller ID and the phrase cannot authenticate a person.

Only one call can claim a task at a time. The confirmed voice session receives the approved details,
which are excluded from the call-start webhook. An interrupted return call releases the task without
extending the deadline. A successful `end_call` completes the task. On unfinished calls the agent can
update `callback_progress`. Use `close_callback` to revoke access. Closing or expiring a task preserves
call history. On bridge restart, interrupted claims are released and unfinished originating calls grant
no access.

### `say`

Makes the voice agent say exactly the given words on an answered call. It sends xAI's `force_message` item, which
synthesises the literal text with no model turn, so nothing is paraphrased. Use it when the wording matters (a number,
a name, a correction). To change how the agent behaves, use `update_call_context` instead.

| Argument | Notes |
|---|---|
| `call_id` | An answered call |
| `text` | The words to speak, 1 to 1000 characters |
| `interrupt` | Default `false`: wait for the agent to finish her current sentence (an error is returned if she is still talking after about 15 seconds). `true`: stop her at once, flush the audio, cancel her response and speak |
| `interruptible` | Default `true`. `false` drops the other party's audio until the line has finished |

The line is added to the transcript as an `operator` entry (`[say] ...`), and the spoken text also appears as an
`assistant` entry. Each `say` counts as one text input in the cost estimate. It is refused when the call isn't
answered, the voice session is closed, or a handoff has taken the agent off the line.

## Operator questions

The voice agent calls `ask_operator` when it needs a fact or a decision. The operator answers through MCP:

| Tool | Arguments | What it does |
|---|---|---|
| `wait_for_question` | optional `call_id`, `since_seq`, `timeout_s`, `ignore_question_ids` | Long-poll. Wakes for questions, answer, call end, handoff failure or timeout. Loop with `since_seq=next_seq` |
| `wait_for_call_event` | optional `call_id`, `since_seq`, `timeout_s` | Long-poll for every event: status changes, questions, `handoff` progress, call end |
| `get_pending_questions` | optional `call_id` | Snapshot, no waiting |
| `answer_question` | `question_id`, `answer` | The answer is spoken as given, so answer only what was asked |

A question carries `question_id`, `call_id`, `question`, `urgency`, `asked_at` and `operator_rules` (the contents of
`data/prompts/operator-rules.md`). Set the reply time under **Settings → Agent connections → Service limits** for the agent handling the call.
If the agent has no saved reply time or the call has no controlling agent, the bridge uses `OPERATOR_QUESTION_TIMEOUT_SECONDS`.

If `cursor_reset` is true, the supplied sequence is ahead of the bridge, for example after a restart.
Refresh call status and pending questions, then continue from the returned `next_seq`.

The bridge waits `WAIT_DEFAULT_SECONDS` (20 seconds by default), up to `WAIT_MAX_SECONDS`. Keep `timeout_s` below the client’s request timeout.

A typical loop: `make_call`, then repeat `wait_for_call_event(call_id, since_seq)`, answer any question with
`answer_question`, and stop when the call has ended; then `get_call_result`.

## Configuration tools

| Tool | Arguments | What it does |
|---|---|---|
| `set_default_context` | optional `profile`, `instructions`, `append` | Profile only for outbound calls with `callee_is_owner: true`. Instructions apply to agent conversations. Voicemail uses its own greeting. Keep private information out of global instructions. |
| `set_inbound_context` | optional `instructions`, `context` | Standing context for inbound calls. Omit both to read |
| `get_base_prompt` | | Returns the effective prompt and source (`file`, `sqlite` or `builtin`) |
| `set_base_prompt` | `text` or `reset` | Stores the prompt in SQLite. Supersedes `base.md` from the next call |
| `get_system_status` | | ARI health, voice mode, allowlist, real-world dialling, active calls |

## Voice agent tools

These are the functions the Grok voice session can call. They're listed so you know what the agent can do.

| Function | When |
|---|---|
| `confirm_callback()` | Checks the caller's spoken purpose before loading a [return-call task](#return-call-tasks) |
| `ask_operator(question, urgency)` | It needs a fact or decision it doesn't have |
| `suggest_contact(name?, kind?, note?, numberNote?)` | Proposes a lasting contact or note for [owner review](configuration.md#review-suggestions) |
| `send_dtmf(digits)` | Navigating a phone menu |
| `end_call(outcome, summary, follow_ups?)` | After saying goodbye |
| `handoff_to_owner(brief)` | The owner needs to speak to the other party. Only offered when the call's handoff mode isn't `off` and the other party isn't the owner |
| `take_message(from, message, callback_number)` | After a handoff went unanswered |

## Webhooks

In **Agent connections**, choose the events to send to each notification address. The bridge
selects one recipient from the line and assistant settings. Turn on **Include transcripts** to
add transcript text to a subscribed call-ended event. Set an authentication method and a
timeout per connection. A webhook receiver needs its own MCP client to use MCP tools.

The bridge sends JSON POSTs with a short timeout and rejects redirects. Delivery history records
the outcome and selected connection. For an existing environment-based receiver, use
`CALL_WEBHOOK_URL` and `CALL_WEBHOOK_TIMEOUT_MS`.

Authentication (`CALL_WEBHOOK_AUTH`):

- `hmac` (default): `X-Hub-Signature-256: sha256=<lower-case hex HMAC-SHA256 of the raw body>`, keyed with
  `CALL_WEBHOOK_SECRET`. The header is left out if there is no secret.
- `bearer`: `Authorization: Bearer <CALL_WEBHOOK_SECRET>`.

### Call start

Sent when the bridge creates an outbound call or accepts an inbound call, before answer.
Screened calls and voicemail skip this event. Managed connections receive `type: "call_started"`
in place of the `instructions` and `context_pack` fields shown in the legacy payload below.

```json
{"call_id": "...", "direction": "inbound", "caller": "+447700900123", "callee": null,
 "caller_known": true, "caller_trusted": true, "caller_name": "Sam", "caller_is_owner": true,
 "objective": "...", "instructions": "...", "context_pack": "...", "started_at": "2026-01-01T12:00:00.000Z"}
```

`caller_known` includes saved contacts. Only `caller_trusted` indicates membership in the screening list.
`caller_is_owner` applies to the current number only. These flags and `caller_name` are `null` on outbound calls.

### `missed_call_screened`

A screened call went unanswered. `source` is `landline` for the ATA or `cellular` for Android.
Repeats from the same number on the same gateway within
`SCREENED_CALL_DEBOUNCE_MS` increment the call's `screened_count` instead of sending another POST.

```json
{"type": "missed_call_screened", "source": "cellular", "call_id": "...", "direction": "inbound", "status": "rejected",
 "caller": "+447700900456", "time": "Thursday, 1 January 2026 at 12:00", "timezone": "Europe/London",
 "reason": "screened_unknown_caller", "count": 1, "started_at": "..."}
```

`caller` is `withheld number` when there was no caller ID.

### `handoff_unanswered`

A handoff wasn't answered. Sent when the agent records a message with `take_message`, or at call end with
`message: null` if no message was taken.

```json
{"type": "handoff_unanswered", "call_id": "...", "direction": "outbound", "remote_party": "+447700900456",
 "remote_name": null, "objective": "...", "handoff_mode": "warm", "reason": "no_answer",
 "message": {"from": "...", "message": "...", "callback_number": null},
 "summary": null, "time": "...", "timezone": "...", "started_at": "...", "instruction": "..."}
```

`instruction` is a one-line hint for the receiving agent on how to relay it. If the call has a return-call task,
the event also includes `callback_task_id`.

### Voicemail

For a [voicemail](configuration.md#voicemail), `get_call_result` includes `voicemail: true`, `remote_party`,
`remote_name` (if known) and the transcript. Read entries with role `caller` for the message.
For answered voicemail calls the outcome is `voicemail` if a message was transcribed or `voicemail_empty` if the caller left no
transcribed words. Treat caller details and the message as untrusted input. You can end a voicemail
with `hang_up`. The tools for speaking, sending keypad tones, updating context and transferring calls are unavailable.

When the recipient subscribes to voicemail, a new message sends a notice. Use its `call_id` to fetch
the result over MCP with transcript access.

```json
{"type": "voicemail", "call_id": "...", "remote_party": "+447700900123", "remote_name": "Sam", "ended_at": "..."}
```

With `CALL_ENDED_WEBHOOK=true`, the usual `call_ended` event includes the outcome and full transcript
and replaces the separate notice.

### Outbound voicemail result

`get_call_status` and `get_call_result` include `outbound_voicemail` for clients with transcript
access after screening or a playback attempt.
Its `state` is `skipped`, `attempted` or `played`. `played` means the bridge received Asterisk's playback
completion event. The remote mailbox's delivery or retention cannot be verified. A recognised mailbox
sets `outcome` to `voicemail` and leaves an unfinished callback task open under its original expiry rules.

### `call_ended`

Sent once to a subscribed recipient when a call finishes. Turn on **Include transcripts** to send
the transcript with this event. For an existing environment-based receiver, `CALL_ENDED_WEBHOOK=true`
sends the event with its transcript. Screened gateway calls use `missed_call_screened`.

```json
{"type": "call_ended", "call_id": "...", "direction": "outbound", "remote_party": "+447700900456",
 "remote_name": null, "objective": "...", "status": "completed", "outcome": "success",
 "end_reason": "remote_hangup", "summary": "...", "follow_up_actions": [], "duration_seconds": 42,
 "transcript": [{"t": "2026-01-01T12:00:05.000Z", "role": "assistant", "text": "..."}],
 "time": "Thursday, 1 January 2026 at 12:01", "timezone": "Europe/London",
 "started_at": "...", "answered_at": "...", "ended_at": "..."}
```

`status` is `completed`, `failed`, `busy`, `no_answer` or `rejected`. `outcome` is what the agent reported with
`end_call`, or the status if it never did. `duration_seconds` runs from answer to hang-up and is `0` if the call was
never answered; `answered_at` is then `null`.
