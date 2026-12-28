# Changelog

All notable changes are listed here. The project uses [semantic versioning](https://semver.org/); before 1.0,
minor versions may include breaking changes.

## Unreleased

- Sync existing Asterisk extensions for routing, screening and transfers. Dashboard publishing now uses dedicated includes on existing servers.

## 0.2.0-beta.2

- macOS setup checks hardware virtualisation before installing or starting Colima and explains when a VM needs nested virtualisation.
- macOS and Windows now explain when Start at login takes effect and that quitting the menu bar or tray app leaves the manager running.
- First-time setup on Windows, macOS and Linux now selects the release channel that matches the installer.
- Windows setup checks hardware virtualisation and WinGet before installing Podman, offers a manual MSI download and explains which setup step failed.
- Fix rootless Podman setup and resume managed containers after a reboot unless the installation was stopped.
- Reconnect managed Asterisk when a Podman update changes the bridge address.
- Mac downloads now use `macos` in their filenames. Existing installations can still find updates.

## 0.2.0-beta.1

- Require signed release manifests on every channel and signed Linux packages and repositories on beta and stable. Allow maintainers to explicitly select unsigned Windows or macOS beta installers with warnings in the release notes.

- Keep scheduled updates within the selected hours and enforce automatic database migration rules after a manager upgrade.
- Close the call history entry when an unanswered phone call cannot reach its fallback.
- Choose Stable, Beta or Development during first-time Linux desktop setup.

- Show Android gateway connectivity separately from SIM and call readiness. Display carrier, voice network, signal strength and roaming when available.
- Pair Voice Calls MCP Gateway with a one-time QR code or manual key. Finish phone-initiated Android call access setup, view phone health and control incoming and outgoing interception from the dashboard.
- Add a Voicemails inbox with message previews, an unread count in the sidebar and read status shared across browsers.
- Play the voicemail beep directly on the caller’s Asterisk channel after the greeting. Fall back to a separate audio cue if the PBX rejects playback.
- Start listening for voicemail even if a playback notification is missing.
- Filter call history by voicemail and read the caller’s message at the top of call details.
- Keep the browser closed during Mac development rebuilds.
- Show the objective and last matching call time in past expected calls, with call summaries in the request details.
- Add a bell beside Settings that opens unapplied PBX changes.
- Add an optional internal voicemail extension that goes straight to the greeting and recording tone.

- Refresh managed phone and gateway registrations within a minute of relay restarts. Show reachability and active calls consistently in Overview and phone settings.
- Restart the Mac phone relay in place during checkout upgrades and wait for the SIP listener. The dashboard reports the managed phone network as offline if the relay is unavailable.

- Show SIP connection details after adding an extension and when selecting it in Overview or phone settings. Group registered phones and gateways under their own headings.
- Apply phone changes independently of host settings. Show the published MCP endpoint on managed installations.
- Measure retained logs and keep available image sizes visible when an older container image is missing.

- Fix saving agent connections with or without webhook notifications.
- Keep the dashboard setup link valid until the first administrator password is set.
- Run the managed distribution on a Mac from a checkout with Colima and a separate test database.

- Protect signing jobs with maintainer approval. Verify Linux packages, repository indexes and update metadata. Check the Windows installer and both bundled programs before release.

- Install Voice Call MCP with the native manager. Reuse an existing container engine and set the first dashboard password in the browser.
- Create a separate Asterisk 22 phone server from Settings, check encrypted two-way audio and recover saved phone settings after a failed change. Existing phone servers stay under their owners’ control.
- Check signed releases, schedule updates between calls and review storage in the dashboard. Keep data during removal or export it with a passphrase.

- List each token’s permissions separately and keep Revoke on one line. Set reply times per agent, including options under a minute.

- Edit one assistant’s name, voice, languages, greetings, disclosure and instructions on one page.
- Review saved values, routing rules and individual phone changes before applying them. Credentials remain hidden.

- Apply saved phones and routing from Phone server/PBX, verify the Asterisk revision and retry failed reloads from the dashboard.
- Link extensions to existing contacts or create a contact while adding a phone. Caller permissions remain separate.
- Group MCP tokens, service limits and optional notifications by agent. Show connection instructions when issuing a token.
- Show the saved outgoing gateway policy and play a short beep before accepting a voicemail message.

- Keep active dashboard sessions signed in and show validation errors beside the affected fields.
- Group instructions, schedules, voicemail and voice settings under Settings. Save PBX changes for setup, accept reachable IPv4 addresses and avoid shared setup usernames.
- Match inside or outside schedules by priority. Route unknown calls to voicemail or the assistant, select any free eligible gateway and override currency and domestic prefix per gateway.
- Show Android and landline setup after saving. Allow a one-hour or unlimited system call cap and require a confirmed request for each listening invitation.

- Start the [standard bridge](docs/local-dashboard.md) before adding a phone server. Create the
  first administrator password in the browser and import a previous installation into an empty
  data directory with `npm run import`.
- Create reusable voice presets and named assistants. Assign a shared assistant, choose one per
  gateway or override it for a scheduled rule. Each call keeps its initial voice and guidance.
- Inspect gateway setup values, track manual confirmation separately from registration and
  renumber phones without losing routes. New extensions require explicit calling permissions.
- Check phone revisions on connection and pause new bridge calls when the phone server
  has a different configuration. Record failed installation attempts for review and retry.
- Store phone revisions, contacts, expected numbers and call history as linked SQLite records.
  Call content and call history have separate retention settings. Both keep records indefinitely
  until the administrator chooses a limit.

- Issue scoped MCP bearer tokens in Agent connections and revoke each client independently.
  The dashboard stores an administrator password verifier and lets you rotate it from Dashboard
  access. Agent notification subscriptions and transcript sharing are independent of MCP access.

- The [dashboard](docs/dashboard.md) now shows live call activity, named phones, searchable
  history and update checks. Add an expected call, preview routing and manage access per number.
  **Upgrade note** — starting the dashboard adopts the trusted list and existing prompt files
  into SQLite. Manage them there from then on. Dashboard preferences override earlier file
  values and can take effect while idle. Internal caller ID follows the assistant name when blank.

- Save reusable schedules and choose incoming rules and screening per gateway. Filter history by
  gateway and test outgoing prices without placing calls. Manage several Android or landline
  gateways, their limits, SIP providers, extensions and assistant notifications in the dashboard.
  The first equipment edit stages a private SQLite profile. [Apply it on the host](docs/dashboard-settings.md)
  and install the matching Asterisk configuration. Existing file-based installations keep working.
- **Upgrade note** — transfers now require a selected phone. If you relied on an implicit
  extension, choose one in **Settings → Call transfers** before using transfers, live listening
  or ringing before voicemail.
- Add or edit an expected call for an entire contact. The phrase is optional for manual requests.
  The call database now uses schema 8. Automated return calls still require a phrase.
- Choose the date format, speaking voice and conversation languages in **Settings**.
  On Linux, private LAN access works on all channels with a password. The local minimum
  is 12 characters, or 16 with an HTTPS proxy. Every release channel uses the same first-time sign-in.
- Bridge images built by the updater can read their application files even under a restrictive umask.

- [Set up the bridge in a browser or terminal](docs/setup.md#guided-setup). Both interfaces resume
  existing installs, check an isolated mock call and keep live voice and paid dialling opt-in.
- The optional [administrator dashboard](docs/dashboard.md) shows devices, calls and callbacks.
  Preview routing and edit contacts, prompts and settings on a private connection.
- Check for bridge updates on the stable, beta or development track. Approve an exact version or opt in to
  idle updates within a maintenance window. The host updater verifies health and restores compatible data
  if the update fails.

- Opt in to warm or cold handoff when the outbound answer sounds human. The bridge waits through
  queues, follows operator menu options and collects a callback message if the owner misses the ring.

- Opt in to leaving an approved outbound voicemail with a reachable return number and a callback task.
  The bridge waits for a recording cue and reports playback separately from mailbox delivery.

- [Inbound schedules](docs/configuration.md#inbound-schedules) can send calls to a phone, the agent or
  voicemail by line and local time. Install the updated dialplan before enabling phone routes.
- [Return-call tasks](docs/mcp.md#return-call-tasks) can temporarily admit a dialled number through screening.
  They expire 72 hours after the outgoing call by default. The agent must confirm the purpose before resuming.
- A private [phone book](docs/configuration.md#phone-book) supports personal greetings, shared business lines
  and separate notes for each number. Voice agent suggestions require owner approval. Screening still uses the trusted list.
- [Automatic routing](docs/configuration.md#automatic-gateway-selection) can choose the lowest permitted
  rate on an available MCP gateway. Fixed routing remains the default.
- [Carrier rates](docs/configuration.md#carrier-rates) estimate Android and landline charges separately
  from AI costs. Each outbound MCP gateway call keeps the price in effect when dialled.
- [Set separate country rules](docs/configuration.md#mcp-gateway-policy) for outgoing MCP calls on Android
  and landline gateways. Existing fixed routes and direct owner dialling stay unchanged.
- The bridge imports settings, prompts, trusted callers, context, call history, transcripts and operator
  questions into `data/voice.sqlite`. Read the [upgrade and recovery steps](docs/setup.md#sqlite-upgrade-and-recovery)
  before switching. New calls and MCP edits are stored only in SQLite.
- Callers hear ringing during handoffs, including private briefings. Set `HANDOFF_WAIT_AUDIO` to `music` or `silence` to change it.
- Restrict the Call Operator's transfer modes with `HANDOFF_ALLOWED_MODES`. Set it to `off` to disable all transfers,
  including voice agent requests and keypad takeover. Live listen can still join on mute.
- Optional live listen rings your handoff phone on mute. Press a configurable key to take over, or let the agent transfer the call on the same line.
- Set the spoken language for incoming and outgoing calls separately. Restrict language changes with an allowlist or blocklist.
- Choose exact greeting scripts for incoming and outgoing calls. The agent can pick a suitable opening or use the operator's selection.
- Optional [incoming voicemail](docs/configuration.md#voicemail) with a custom greeting, ring time,
  message limit and Call Operator notifications. To ring your phone first, install the updated dialplan.
- Android and landline calls now share one screening setting, trusted list and fallback phone.
  `INBOUND_SCREENING` defaults to `true`. Existing `INBOUND_LANDLINE_SCREENING` values apply to both
  gateways until you switch to the new name. Missed-call alerts identify the gateway and group repeats per line.
- After a handoff, only the person taking the call hears a short connection tone. Set `HANDOFF_CONNECT_TONE=false` to disable it.
- [Run the bridge on Docker Desktop](docs/desktop.md) on macOS or Windows with a separate Linux Asterisk over SSH.
  Existing Linux installs need no changes.

## [0.1.0-beta](https://github.com/ByronTudhope/voice-call-mcp/releases/tag/v0.1.0-beta) · 2026-12-25

[Beta release notes](docs/release-notes.md)

### Distribution
- The [Voice Call MCP repository](https://github.com/ByronTudhope/voice-call-mcp) uses `main`.
  Existing Compose service names and the `mcp-voice-calls-stdio` command stay the same.
- The runtime image uses updated Alpine packages and leaves npm in the build stage.

### Upgrade notes
- Run `scripts/init-env.sh` as the non-root project owner before Compose. It seeds private Markdown in
  `data/prompts/` and records the numeric UID and GID. Review trusted callers and remove example entries.
- Only outbound calls explicitly marked as owner calls receive the profile. Global instructions remain shared.
- Handoff now requires a confirmed mute before callers rejoin. Interrupted private briefings end the call.
- Use Asterisk 22.8 or later in the 22 series. Re-render the templates for configurable PSTN prefixes.
- The end-to-end script requires an isolated mock stack. See [setup](docs/setup.md#isolated-end-to-end-check).

### Added
- `say` MCP tool: the voice agent speaks exact text on a live call (xAI `force_message`), with optional `interrupt`.
- `call_ended` webhook with outcome, duration and transcript, opt-in with `CALL_ENDED_WEBHOOK=true`.
- `resources/`: MCP client templates (Cursor, Claude Code, Claude Desktop, VS Code, generic HTTP) and a
  curl check.
- stdio MCP wrapper (`bridge/src/stdio.ts`, `npm run stdio`, bin `mcp-voice-calls-stdio`) for clients that can't use
  HTTP, such as Claude Desktop. Forwards to the running bridge using `MCP_URL` and `MCP_TOKEN`.
- Semgrep scan in CI.
- Docker image workflow for ghcr.io (manual only for now) and a commented-out `image:` line in `docker-compose.yml`.
- Landing page in `site/` and a Pages workflow (manual only for now).
- Hardware link for the Grandstream HT813 in `docs/devices.md`.
- Call handoff to the owner: `warm`, `cold` and `monitored` modes, set per call with `make_call`'s `handoff`
  argument or mid-call with the `handoff_call` MCP tool. The voice agent gets `handoff_to_owner` and `take_message`.
  Unanswered handoffs return the caller to the agent, who takes a message, and fire a `handoff_unanswered` webhook
  and `handoff` event. Off by default (`HANDOFF_DEFAULT_MODE=off`).
- Music on hold during handoffs (`scripts/get-moh.sh`, install the WAV files on the Asterisk host).
- Siperb support (extension 1006): outbound TLS registration for push and CallKit, with direct media.
- Grandstream HT813 (FXO) landline trunk with caller screening, screened-ring extension and `missed_call_screened`
  webhook. Short registration expiry so the ATA recovers quickly after an Asterisk restart.
- astdb persistence (`asterisk.conf` `astdbdir`, keep `/var/lib/asterisk/db` on persistent storage) so registrations survive restarts.
- `HOME_COUNTRY_CODE` for national number matching and PSTN dialling.
- `npm test` runs the offline checks.
- Docs: setup, Asterisk, architecture, configuration, devices (including Android gateway over USB), networking, MCP,
  handoff, security, troubleshooting. `agent-install.md` for AI-agent installs and a Call Operator setup prompt.

### Fixed
- Unknown landline callers who hang up while the fallback phone rings now generate a missed call.
  Re-render and install both screening contexts to enable this.

### Changed
- Split playback, handoff, screening and call storage out of `calls.ts`. Existing call records and transcripts keep their format.
- Asterisk is not bundled: `docker-compose.yml` runs the bridge (and optional mock-grok) only. The Asterisk templates,
  render script and [docs/asterisk.md](docs/asterisk.md) cover configuring your own.
- All containers use host networking. Bridge and mock-grok listen on `127.0.0.1` by default; mock-grok moved to
  port 8091 and runs under the `mock` compose profile.
- One set of Asterisk templates (the old per-host profiles were merged). Gateway transports moved into `pjsip.conf`.
- Neutral defaults: `OWNER_NAME="the owner"`, `AGENT_NAME=Ava`, `OWNER_TIMEZONE=UTC`. Gender-neutral wording for
  the owner in tool descriptions and prompts.
- Project and package renamed to mcp-voice-calls. `scripts/ast.sh` works with native Asterisk or `AST_CONTAINER`.

### Removed
- Hard-coded country-specific dialling and per-host device entries.
