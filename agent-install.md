# Agent install guide

Start with the [native installer](docs/installation.md) for Mac, Windows or Linux when the
selected release includes packages. Use the [source instructions](#source-installation) for a
development checkout or a source-only release. Follow one path. The manager handles storage and containers
for native installations.

## Rules for the agent

- **Never print, echo, log or paste secrets** (`.env` values, API keys, SIP passwords, tokens). Don't `cat .env`.
  Read single non-secret keys with `grep '^KEY=' .env`. To check a secret is set, use `grep -c '^KEY=.\+' .env`.
- Ask before changing firewall rules, publishing a service, replacing an Asterisk configuration,
  buying credits or taking an irreversible action. Keep a rollback path and record what changed.
- **Keep tests local.** Use synthetic data and internal audio checks. Never test with a live line,
  production PBX or real webhook. Only enable external calling with explicit approval.
- Let the user enter passwords, keys and tokens directly. Keep phone numbers, transcripts and
  unfiltered logs out of reports. Leave unrelated containers and services alone.

## Native installation

1. Check for an existing installation first. For a migration, plan to stop the source when idle
   and choose **Restore existing data** during setup instead of starting fresh. Keep the original intact. A checkout import requires
   a new dashboard password and fresh MCP tokens.
2. Match the operating system and CPU to a [release package](docs/installation.md#download).
   [Verify the download](docs/distribution.md#verify-downloaded-files). Open Voice Call MCP
   as the user who runs the local container engine. Reuse a running engine or follow setup to
   start or install one with the user’s approval.
3. For a fresh setup, choose **Install Voice Call MCP**. Let the user set their password in the
   browser. Keep the app and container engine running.
4. Open **Settings → Phone server/PBX**. Choose **Create phone server** for a separate Asterisk 22
   instance. Select an address reachable by the phones. If the user manages their own PBX, follow
   [Connect existing phone server](docs/asterisk.md#connect-existing-asterisk) with their approval.
   Leave its configuration under their control.
5. Under **Extensions**, add a softphone and grant only the required internal permissions.
   A new installation has no example phones. Review **Saved changes** under **Phone server/PBX**
   and choose **Apply configuration** when idle. Let the user register the phone using
   **Connection details**. Verify reachability in **Overview** and run **Test internal audio**
   on the managed server.
6. For live voice, have the user review provider costs, enter their API key under **Voice providers**
   and choose live mode. Review the assistant’s voice, disclosure and instructions under
   **Assistant settings**. Apply pending changes when idle.
7. For MCP access, use **Settings → Agent connections → Shared MCP settings** to locate the endpoint.
   Use that address for the [operator connection](#connect-the-operator). Keep the endpoint private.
   Add outside lines only when requested. Check [gateway permissions](docs/dashboard.md#configuration)
   and preview routing without placing calls.

For a failed application update, use **Repair** in the host app. See [storage and removal](docs/installation.md#storage-and-removal)
before uninstalling. Keep personal data unless the user explicitly requests deletion.
The Compose and rollback commands below apply only to a source checkout.

## Source installation

### 0. Check prerequisites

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

### 1. Get the code and create `.env`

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

Keep `GROK_MODE=mock` and webhooks disabled through step 3. The user enters the xAI key in step 4.
The key helper immediately enables live mode. The user enters optional Siperb values directly in `.env`.

### 2. Render and install the Asterisk config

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

### 3. Start the bridge in mock mode

```bash
grep -qx 'GROK_MODE=mock' .env && docker compose --profile mock up -d --build
docker compose ps
curl -s http://127.0.0.1:8790/healthz
```

On the host, open the [dashboard](docs/dashboard.md) on loopback and have the user set their
administrator password. Check that the health response reports `ari: true`.
Ask the user to register a softphone as `1001` ([docs/devices.md](docs/devices.md#softphones)) and read the
password from `.env` themselves. They dial `600` (echo) and `1002` (agent, tones in mock mode).

### 4. Go live

After confirming provider costs and getting approval, have the user run `./scripts/set-xai-key.sh`.
Check the connection mode under **Voice providers**. Stop the mock service once live with
`docker compose --profile mock stop mock-grok`.

### 5. Connect the operator agent

For a local client, use the source bridge endpoint `http://127.0.0.1:8790/mcp` with the default port.
For a remote client, **ask first** before sharing the endpoint on a private tailnet. For example,
`sudo tailscale serve --bg --https=8443 http://127.0.0.1:8790` provides
`https://<host>.<tailnet>.ts.net:8443/mcp`. Never use Funnel or a public proxy.

Follow [Connect the operator](#connect-the-operator) with the chosen endpoint.

### 6. Optional: phones and gateways

Follow [docs/devices.md](docs/devices.md). Add the requested Android or landline gateway and
review its incoming and outgoing permissions. External dialling also requires installation-wide
permission. **Ask before enabling it** and review blocked prefixes and allowed extensions.

### Verify the source installation

- `docker compose ps`: bridge running.
- `./scripts/ast.sh "pjsip show contacts"`: devices registered.
- `get_system_status` over MCP: ARI connected, expected voice mode.
- `git status`: no `.env`, `data/` or `asterisk/etc/` files staged.

### Roll back a source installation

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

## Connect the operator

1. The user issues a client bearer token under **Agent connections**, grants the required permissions,
   and enters the token and the endpoint from the chosen installation path in the MCP connector.
2. Set up the operator bot with [prompts/call-operator.md](prompts/call-operator.md).
3. For a [Grok Bot routine](docs/setup.md#7-connect-grok-bot-or-another-mcp-client), the user saves
   the notification address and routine key under **Agent connections** with bearer authentication.
4. If the token has `system:read` permission, call `get_system_status` and check the connection and voice mode.
   Do not place a call to verify the token.
