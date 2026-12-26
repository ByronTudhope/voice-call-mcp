# Agent install guide

This guide is for an AI agent installing Voice Call MCP. Follow it step by step. Stop and ask the user
whenever a step says so. Human-oriented docs are in [docs/](docs/).

## Rules for the agent

- **Never print, echo, log or paste secrets** (`.env` values, API keys, SIP passwords, tokens). Don't `cat .env`.
  Read single non-secret keys with `grep '^KEY=' .env`. To check a secret is set, use `grep -c '^KEY=.\+' .env`.
- **Ask before anything irreversible or exposed**: router port forwards, firewall changes, `tailscale serve`, replacing
  an existing Asterisk config, buying credits, enabling real-world dialling.
- **Don't place real phone calls** to test. Test with extensions (`600`, `1002`) and mock mode. Real calls only when the
  user asks for a specific call.
- **Keep a rollback path**: back up any file you replace and note every change you make.
- Work in the repo folder. Don't touch unrelated services or containers.

## 0. Check prerequisites

These steps assume one Linux host. For macOS or Windows use [Docker Desktop setup](docs/desktop.md) instead.

```bash
uname -s                                   # must be Linux
docker --version && docker compose version # Docker Engine + Compose v2
command -v git openssl perl curl
asterisk -V 2>/dev/null || echo "no native asterisk"   # or ask where their Asterisk runs
ip -4 addr show                            # find the LAN address
```

Ask the user:

1. Where Asterisk runs (native, or the container name), and whether it already serves other phones. If there's no
   Asterisk 22.8 or later in the 22 series with `chan_websocket`, stop and tell them it's required ([docs/asterisk.md](docs/asterisk.md)).
2. The host's LAN IP to use (confirm it has a DHCP reservation).
3. Owner name, agent name, timezone (IANA) and home country calling code.
4. Which phones and gateways they want: softphone, Siperb, landline ATA, Android gateway.

## 1. Get the code and create `.env`

Use the non-root Linux account that will own the private data and run Compose.

Use the checkout containing this guide. For a new installation, clone the official repository.

```bash
git clone --branch main https://github.com/ByronTudhope/voice-call-mcp.git && cd voice-call-mcp
```

Run the setup script from the repository root.

```bash
./scripts/init-env.sh        # generates secrets; prints only key names
```

Set non-secret values without printing the file (repeat per key):

```bash
set_env() { K="$1" V="$2" perl -i -pe 's/^\Q$ENV{K}\E=.*/$ENV{K}=$ENV{V}/' .env; }
set_env HOST_LAN_IP 192.168.1.20
set_env OWNER_NAME '"Sam"'
set_env AGENT_NAME Ava
set_env OWNER_TIMEZONE Europe/London
set_env HOME_COUNTRY_CODE 44
set_env AST_CONTAINER ''     # Asterisk container name, if any
```

Keep `GROK_MODE=mock` and webhooks disabled through step 3. The user enters the xAI key in step 4 and
the webhook secret in step 5. The key helper immediately enables live mode. The user enters optional Siperb
values directly in `.env`.

## 2. Render and install the Asterisk config

```bash
./scripts/render-config.sh
```

- If Asterisk is dedicated to this project: back up `/etc/asterisk` (or the container's config folder), then install
  the rendered files as in [docs/asterisk.md](docs/asterisk.md#option-1-use-the-rendered-files-as-your-config).
  **Ask first.**
- If Asterisk serves other things: merge only the required parts
  ([option 2](docs/asterisk.md#option-2-merge-into-an-existing-asterisk)) and show the user the diff before applying.

Hold music (optional): `./scripts/get-moh.sh`, then copy to Asterisk's MOH folder.

Check:

```bash
./scripts/ast.sh "core show channels count"   # must be 0 before any restart
./scripts/ast.sh "module reload res_pjsip.so"
./scripts/ast.sh "dialplan reload"
./scripts/ast.sh "pjsip show endpoints"       # 1001, 1003, 1005 (+ enabled trunks)
./scripts/ast.sh "ari show users"
```

## 3. Start the bridge in mock mode

```bash
grep -qx 'GROK_MODE=mock' .env && docker compose --profile mock up -d --build
docker compose ps
docker logs --tail 50 mcp-voice-calls-bridge   # expect "voice=MOCK" and "[ari] connected"
curl -s http://127.0.0.1:8790/healthz
```

Ask the user to register a softphone as `1001` ([docs/devices.md](docs/devices.md#softphones)); tell them to read the
password from `.env` themselves. They dial `600` (echo) and `1002` (agent, tones in mock mode).

## 4. Go live

The user runs `./scripts/set-xai-key.sh`. Then check `docker logs --tail 20 mcp-voice-calls-bridge` shows
`voice=LIVE xAI` and ask them to dial `1002` again. `docker compose --profile mock stop mock-grok` once live.

## 5. Connect the operator agent

1. **Ask first**, then publish MCP on the tailnet only:
   `sudo tailscale serve --bg --https=8443 http://127.0.0.1:8790`. Never Funnel or a public proxy.
2. The user adds an MCP connector with `https://<host>.<tailnet>.ts.net:8443/mcp` and the bearer token. Tell them to
   copy `MCP_TOKEN` from `.env` themselves.
3. Set up the operator bot with [prompts/call-operator.md](prompts/call-operator.md).
4. For a [Grok Bot routine](docs/setup.md#7-connect-grok-bot-or-another-mcp-client), the user sets
   `CALL_WEBHOOK_URL` and `CALL_WEBHOOK_AUTH=bearer` in `.env` and enters the routine key alone via
   `./scripts/set-webhook-secret.sh`. The helper restarts the bridge. Other webhook receivers may use HMAC.
5. Verify: from the operator agent, call `get_system_status`. Then `make_call` to extension `1001` with
   `confirm: true`, after the user says they're ready to answer.

## 6. Optional: phones and gateways

Follow [docs/devices.md](docs/devices.md). Real-world dialling needs both `ANDROID_GW_ENABLED=true` and
`ENABLE_REAL_WORLD_DIALLING=true`. **Ask the user before enabling it**, and check `DENIED_PREFIXES` covers their
country's premium ranges.

## Verify

- `docker compose ps`: bridge running.
- `./scripts/ast.sh "pjsip show contacts"`: devices registered.
- `get_system_status` over MCP: ARI connected, expected voice mode.
- `git status`: no `.env`, `data/` or `asterisk/etc/` files staged.

## Rollback

```bash
docker compose --profile mock down                    # stop the bridge and mock service
# Only for a dedicated native install replaced in step 2, after checking the backup.
# Keep the current configuration available if the restore fails.
backup=/etc/asterisk.before-mcp-voice-calls
sudo test -s "$backup/asterisk.conf" && sudo test -s "$backup/pjsip.conf" &&
  sudo test ! -e /etc/asterisk.rollback-copy &&
  sudo test ! -e /etc/asterisk.restore &&
  sudo cp -a "$backup" /etc/asterisk.restore &&
  sudo mv /etc/asterisk /etc/asterisk.rollback-copy &&
  if sudo mv /etc/asterisk.restore /etc/asterisk; then
    sudo asterisk -rx "core restart when convenient"
  else
    sudo mv /etc/asterisk.rollback-copy /etc/asterisk
  fi
sudo tailscale serve --https=8443 off                 # if you published MCP
```

Then remove the MCP connector from the agent. `.env` and `data/` stay in the repo folder until the user deletes them.
