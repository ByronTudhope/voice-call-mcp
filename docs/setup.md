# Setup from source

For the native app, use [Install Voice Call MCP](installation.md). The steps below apply to a development checkout.

For a macOS or Windows bridge and separate Linux PBX, follow [Docker Desktop setup](desktop.md).

This guide takes you from a fresh Linux host to a working phone line for your agent. Steps 1 to 5 work in mock
mode with no API key.

## Guided setup

Use the wizard in a fresh or existing checkout as a regular user. It runs on the host and works
before the bridge or dashboard is running. You need Node 24, Docker with Compose, Bash, Perl,
OpenSSL and `jq`. On Windows, work inside Ubuntu in WSL 2 with Docker Desktop integration.
From the repository root, install the bridge dependencies and choose one interface.

```bash
npm ci --prefix bridge
node scripts/setup.ts          # interactive terminal
node scripts/setup.ts --web    # local browser instead
```

Open the private link printed by the web command on the same computer. Anyone with the link
can change this installation. Keep it private, avoid port forwarding and stop with Ctrl+C
when finished. If port 8791 is occupied, use `node scripts/setup.ts --web 8792`.

1. **Check prerequisites.** A port in use can indicate an existing installation. Check the
   owning service before changing the MCP port. The isolated test does not use host ports.
2. **Configure.** On Linux, enter the PBX's private LAN IPv4 address. For [Docker Desktop](desktop.md),
   prepare the separate Linux PBX and enter its SSH address and generated ARI and media passwords.
   Enter names, voice languages, time zone, an optional transfer phone and voicemail preference.
   Set a separate [dashboard](dashboard.md) password of at least 12 characters for local access
   or 16 for an HTTPS proxy. On native loopback with a configured dashboard port, you can leave
   this field empty and choose the password in the browser after starting the bridge.
   Save to initialise missing secrets. Reopen to resume. Existing passwords are kept unless
   replaced explicitly. Custom prompts, contacts and unrelated settings are preserved.
   The wizard checks edits against all saved preferences, including language restrictions.
   The wizard uses `.env` overrides except for preferences already saved in the dashboard.
   Edit those preferences in the dashboard.
   Use one literal `KEY=value` assignment per line.
3. **Run the isolated test.** The wizard builds the production bridge and runs
   [the mock suite](../scripts/ci-mock-calls.sh) on a disposable, offline Docker network.
   It verifies SIP registration, MCP authentication, synthetic audio in both directions and
   hangup. It uses fresh synthetic settings even on a live installation. Allow time to download
   images. Success is remembered in `data/.setup-mock-passed`. Rerun after upgrades.
4. **Connect.** Follow the platform instructions shown to install the PBX configuration and
   start the bridge. Register your configured extensions using
   [the softphone guide](devices.md#softphones). The optional running-bridge check verifies ARI.
   It also checks MCP authentication and registration for the legacy extension when an active
   installation token is available.
   The isolated test cannot verify your own PBX, passwords or SSH link.
5. **Optional live services.** After a successful mock test, confirm live voice separately
   and enter your xAI key privately. Only its format is checked locally. Voice audio will
   reach xAI once live mode starts. Configure a [gateway](devices.md) separately before opting
   into paid phone calls. That switch affects both MCP and owner-device calls. The wizard
   neither starts services nor changes either switch when saving ordinary setup settings.
   Review `.env`, reinstall the dialplan for gateway changes and recreate the bridge when idle.

## 1. Prerequisites

- Linux host (tested on Ubuntu) with Docker Engine and Docker Compose v2.
- `git`, `openssl`, `perl`, `curl`.
- The host's LAN address. Use a DHCP reservation so it doesn't change; Asterisk binds to it.
- For live calls: an xAI API key (step 6).
- For real phone numbers: a gateway (landline ATA or Android phone), see [devices.md](devices.md).

- Asterisk 22.8 or later in the 22 series with `chan_websocket` and `res_websocket_client`, running on the same host. It is not bundled; see
  [asterisk.md](asterisk.md). Tested with 22.11 and 22.12.

## 2. Get the code and create `.env`

Clone [Voice Call MCP](https://github.com/ByronTudhope/voice-call-mcp) on the Linux host.

```bash
git clone --branch main https://github.com/ByronTudhope/voice-call-mcp.git && cd voice-call-mcp
```

Run the setup script from the repository root.

```bash
./scripts/init-env.sh
```

`init-env.sh` copies `.env.example` to `.env` (chmod 600), fills empty secrets (`ARI_PASSWORD`, `MEDIA_WS_PASSWORD`,
`MCP_TOKEN`, SIP and gateway passwords) with random values, and creates `data/`, `asterisk/moh/` and
`prompts/trusted-callers.json`. Running it again keeps existing values.
Run it as the regular Linux account that owns this checkout. Compose uses its numeric `BRIDGE_UID` and
`BRIDGE_GID` to access the private files. On upgrades verify that this account owns `data/` and can
read `prompts/trusted-callers.json`. Before dashboard adoption, edit the local copies in `data/prompts/`. The tracked originals
only seed missing copies. Review any owner entries left over from older example files.

Edit `.env` and set at least:

| Variable | Example | Why |
|---|---|---|
| `HOST_LAN_IP` | `192.168.1.20` | SIP and RTP bind here |
| `OWNER_NAME` | `"Sam"` | How the agent refers to you |
| `AGENT_NAME` | `Ava` | The name the voice agent uses |
| `OWNER_TIMEZONE` | `Europe/London` | Times in webhooks and prompts |
| `HOME_COUNTRY_CODE` | `44` | Lets national numbers (`07...`) match and be dialled |

All variables are listed in [configuration.md](configuration.md).

## 3. Render the Asterisk config

Asterisk config files can't read environment variables, so `render-config.sh` fills the templates in
`asterisk/templates/` with values from `.env` and writes them to `asterisk/etc/` (git-ignored). You then install
them into your Asterisk (step 4):

```bash
./scripts/render-config.sh
```

It refuses to run if a required value is empty. Optional parts (Android gateway, HT813, Siperb) render as empty
stubs unless enabled. Re-run it after every `.env` or template change, reinstall the changed files and reload
Asterisk (step 5).

## 4. Configure Asterisk

Asterisk is not bundled. Use your own Asterisk 22.8 or later in the 22 series with `chan_websocket` on the same host as the bridge, and follow
[asterisk.md](asterisk.md): which rendered files to install, the parts the bridge needs, hold music and keeping
registrations across restarts. If Asterisk runs in Docker, set `AST_CONTAINER` in `.env` so `./scripts/ast.sh` works.

## 5. Start and test (mock mode)

```bash
grep -qx 'GROK_MODE=mock' .env && docker compose --profile mock up -d --build
docker compose ps
docker logs --tail 30 mcp-voice-calls-bridge      # look for "voice=MOCK" and "[ari] connected"
./scripts/ast.sh "pjsip show endpoints"
```

Register a softphone as `1001` (see [devices.md](devices.md#softphones)). Dial `600` (echo test), then `1002`.
In mock mode the "agent" answers with tones: 1200 Hz is AI speech and caller audio at 400 Hz is echoed back.

After changing templates or `.env`:

```bash
./scripts/render-config.sh
# copy the changed files into your Asterisk config folder (asterisk.md), then:
./scripts/ast.sh "module reload res_pjsip.so"   # PJSIP changes; active calls stay up
./scripts/ast.sh "dialplan reload"              # extensions.conf changes
docker compose up -d bridge                      # bridge settings in .env
```

Check `./scripts/ast.sh "core show channels count"` before restarting Asterisk, because a restart drops calls.

## 6. Go live with the Grok API

1. Create an API key at [console.x.ai](https://console.x.ai). Check your API access and
   [current rates](https://docs.x.ai/developers/models) before starting a live session.
2. `./scripts/set-xai-key.sh` asks for the key with hidden input, sets `GROK_MODE=live` and restarts the bridge.
3. `docker logs mcp-voice-calls-bridge | tail` should show `voice=LIVE xAI`. Dial `1002`.

Back to mock: `./scripts/set-mode.sh mock`. If `GROK_MODE=live` and the key is missing, the bridge exits with a clear
message. Cost is estimated per call from `COST_PER_MINUTE_USD` and `COST_PER_TEXT_ITEM_USD` (defaults $0.08 per
minute of realtime session and $0.004 per text input) and stored as `estimated_cost_usd`.

You can stop the mock container once you're live: `docker compose --profile mock stop mock-grok`.

## 7. Connect Grok Bot (or another MCP client)

The MCP server is at `http://127.0.0.1:8790/mcp` (Streamable HTTP, `Authorization: Bearer <client-token>`). It only
listens on loopback. To reach it from your agent, publish it on a private network, for example with Tailscale:

```bash
sudo tailscale serve --bg --https=8443 http://127.0.0.1:8790
# URL: https://<host>.<tailnet>.ts.net:8443/mcp      undo: sudo tailscale serve --https=8443 off
```

Do not use Tailscale Funnel or a public reverse proxy for this endpoint.

### Set up a Call Operator in Grok Bot

The bridge uses a webhook to wake the operator. The operator uses MCP to read the brief and send answers back.

1. Create a dedicated **Call Operator** bot. Paste the [operator prompt](../prompts/call-operator.md) into its
   instructions and replace the owner and agent placeholders.
2. Give the bot [private network access](https://docs.grok.com/grok-bot/private-networks) to the bridge. Add a
   Streamable HTTP connector with the full HTTPS URL ending in `/mcp`. Issue a client token in
   **Agent connections** with the permissions the operator needs. Set it as the connector’s bearer
   token. Grant service status access to check the voice mode and ARI connection using `get_system_status`.
3. Ask the bot to create a [webhook routine](https://docs.grok.com/grok-bot/routine-triggers#webhooks).
   In **Agent connections**, enter the final HTTPS notification address, choose bearer authentication,
   and enter the routine key. Select the events to deliver and assign the connection to a line or assistant.
4. To handle incoming calls, have the routine look for [call starts](mcp.md#call-start) with
   `direction: "inbound"` and `type: "call_started"`. The bridge sends these before it answers.
   Screened gateway calls and voicemail use their own events. Existing environment-based receivers
   can keep using their current configuration and call-start format.
5. Use the event's `call_id` for `get_call_context` and `wait_for_call_event`. Loop until the call ends, passing
   each `next_seq` as the next `since_seq`. On an `ask_operator` question, call `answer_question` with the
   `question_id` and just the answer the caller may hear. Use `update_call_context` for changes to the brief.
   See [operator questions](mcp.md#operator-questions) for timeouts and recovery.

Test from a local softphone. Check that the bot receives the matching call ID. To test a spoken reply in live
mode, ask a question that needs the operator and verify what you hear. A successful HTTP response confirms
receipt only. Check the routine run as well.

### Other MCP clients

Templates for Cursor, Claude Code, Claude Desktop, VS Code and other clients are in
[`resources/`](../resources/README.md). `resources/curl-check.sh` tests the URL and token from a shell.

### Stdio clients (Claude Desktop)

Some clients can only start a local program and talk to it over stdin and stdout. `bridge/src/stdio.ts` is that
program: it forwards every tool list and tool call to the running bridge over HTTP, so the tools are always the
bridge's own. It takes these settings from the client process environment. It does not load the checkout’s `.env` automatically.

| Variable | Default | |
|---|---|---|
| `MCP_TOKEN` | required | An issued token from Agent connections or an active installation token |
| `MCP_URL` | `http://127.0.0.1:8790/mcp` | The bridge's MCP URL, e.g. the `tailscale serve` URL when the client is on another machine |

```bash
cd bridge && npm ci               # once, on the machine that runs the client
# Bash, local bridge. Set MCP_URL first if connecting over a private network.
read -rsp 'MCP token: ' MCP_TOKEN && echo
MCP_TOKEN="$MCP_TOKEN" node src/stdio.ts
unset MCP_TOKEN
```

Config for Claude Desktop is in [`resources/claude-desktop.json`](../resources/claude-desktop.json) (needs Node 23.6
or newer; use the full path to `node` if Claude Desktop can't find it). It exits with a one-line reason on stderr if
the token is missing or wrong, or the bridge can't be reached, and stops when the client closes its end. If the bridge
restarts, check call status before retrying any interrupted request. The package also declares it as the
`mcp-voice-calls-stdio` bin.

## Updates

Use the [host updater](updates.md) to check release tracks, approve an exact bridge version and schedule checks.

## Prebuilt image

Compose builds the image locally from `./bridge`. The [Docker image workflow](../.github/workflows/docker.yml)
runs manually. Running it from `main` with **Push** enabled publishes `ghcr.io/byrontudhope/voice-call-mcp`
with the `latest` tag and a commit tag.

Once an image is published, edit [docker-compose.yml](../docker-compose.yml) for both services. Comment out
`build:` and the local `image:` line, then enable the registry image with the published tag or digest.
Run `docker compose --profile mock pull` and repeat the startup step without `--build`.

## Optional webhooks

For your own receiver, set `CALL_WEBHOOK_URL` and use `./scripts/set-webhook-secret.sh` to set
`CALL_WEBHOOK_SECRET`. The default authentication method is HMAC. Grok Bot routines use bearer authentication
as described above. To receive the outcome, duration and transcript when a call ends, set
`CALL_ENDED_WEBHOOK=true`. See [webhook payloads and authentication](mcp.md#webhooks).

## Operator rules

`data/prompts/operator-rules.md` is sent with every question the voice agent asks, so the operator
agent knows how to answer (for example, "be brief"). Edit it any time; no restart needed.

## 8. Add phone lines

- Your own phones: [softphones and Siperb](devices.md).
- Landline: [Grandstream HT813 or similar FXO ATA](devices.md#landline-ata-grandstream-ht813).
- Mobile number: [Android gateway](devices.md#android-gateway).

Android and landline calls share one [trusted list](configuration.md#trusted-callers). Screening is on
by default. Add the numbers you want your agent to answer before testing incoming calls.

External calling requires **Settings → Gateways → External calls** and an outgoing gateway.
For legacy file-based setups, set both `ANDROID_GW_ENABLED=true` and `ENABLE_REAL_WORLD_DIALLING=true`.

## Moving from a bundled installation

1. Back up the old deployment, including its environment, private prompts, trusted callers, call data,
   rendered config and Asterisk database. Check that the backup is readable. Keep the old checkout.
2. Prepare a separate checkout. Keep the existing Asterisk instance running. Merge required settings
   using [option 2](asterisk.md#option-2-merge-into-an-existing-asterisk). Preserve matching ARI, SIP
   and media credentials. Remove old Compose file overrides from the new environment and shell.
3. Review country code, blocked premium prefixes, gateway format, handoff modes and time zone explicitly.
   Keep real dialling and webhooks off. Review global instructions and the outbound owner profile.
4. Wait for calls to finish. Stop only the old bridge and mock service before starting the new ones.
   Confirm mock mode and ARI connectivity, then verify echo and extension calls before enabling live voice.
5. To revert, stop the new bridge and mock, restore any changed Asterisk files from the verified backup,
   reload Asterisk and restart the old bridge from its original checkout.

## Updating

```bash
git pull
./scripts/init-env.sh            # fills generated secrets and missing local prompts
./scripts/render-config.sh
if grep -qx 'GROK_MODE=mock' .env; then
  docker compose --profile mock up -d --build
else
  docker compose up -d --build bridge
fi
```

Read [CHANGELOG.md](../CHANGELOG.md) first.

### SQLite upgrade and recovery

1. Finish active calls and stop the old bridge. Run only one bridge per data directory. Check that
   the bridge account owns `data/`, can read private prompts and has room for the database and journal.
2. Start the new bridge. Before opening the listeners it imports the existing files into
   `data/voice.sqlite` in one transaction. It checks counts, content and call links before committing.
   Keep the originals private. JSON files stop receiving writes. [Prompt and setting precedence](configuration.md)
   explains which edits still take effect.
3. If startup fails, read `data/migration-error.txt` locally. Check disk space and permissions if no
   report could be written. Correct the indicated source and restart. For a torn JSONL line, compare the
   matching call JSON and Markdown and recover the complete entry before retrying. A failed import
   rolls back automatically. Never lower the schema version or delete the database to force a retry.
4. Verify recent calls and transcripts via MCP and check the active prompt and context. Orphaned
   questions remain in history. Pending questions expire on restart.

**Rollback.** Before accepting new writes you can stop the new bridge and restart the previous version
with the unchanged legacy files. The old bridge cannot read SQLite. After cutover, use a release compatible
with the database. If an older bridge wrote new files during rollback, reconcile those changes privately
before switching again. A successful migration never reimports call history or context files.

## Running the tests

```bash
cd bridge && npm ci
npm run typecheck
npm test                       # offline checks, no Asterisk needed
```

### Isolated end-to-end check

Use a disposable checkout and dedicated Asterisk with only test phones. The script registers as 1003,
changes standing context and operator rules temporarily, and creates call records. It cannot verify where
your PBX routes those extensions. Never enable this on a personal or production stack.

1. Start with the example configuration. Set `E2E_ISOLATED=true` in the test checkout's `.env`. Keep
   `GROK_MODE=mock`, the default local mock URL, no webhook URL, both handoff modes off, and gateway and
   real dialling switches off. Allow 1003 and exclude both 1005 and the wildcard.
2. From the repository root run `docker compose --profile mock up -d --build`. Confirm ARI is connected.
3. From `bridge/` run `node test/e2e.ts`. Without Node, use `./scripts/test-docker.sh test/e2e.ts` from the root.
4. Tear down the disposable stack. The opt-in belongs only in that checkout.
