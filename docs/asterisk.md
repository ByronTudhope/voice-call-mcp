# Configuring your Asterisk

Voice Call MCP doesn't ship Asterisk. You run Asterisk 22.8+ in the 22 series (tested with 22.11 and 22.12) on Linux,
natively or in your own container with host networking. This page covers what to install from this repo.

## Requirements

- Asterisk 22.8 or later in the 22 series with `chan_websocket` and `res_websocket_client` for JSON media commands and transport data. See the [WebSocket driver requirements](https://docs.asterisk.org/Configuration/Channel-Drivers/WebSocket/).
- `res_ari`, `res_stasis`, `res_pjsip`, `res_musiconhold` loaded (they are by default).
- Run the bridge on the same host or use the [desktop SSH tunnel](desktop.md). Both use loopback for ARI (8088) and media (9099).

## Dashboard installations

After [installing the phone profile](dashboard-settings.md), render with Node 24 available.
The renderer reads the revision selected in `.env` and the matching private
`data/phone-system.sqlite`. A pending draft cannot change the generated files. For a
separate Linux PBX, use the PBX’s LAN address and credentials at render time.

Managed accounts are generated in `pjsip.conf`. The three optional legacy account files become
empty stubs. The installed dialplan must include each private `from-line-…` and `to-line-…` context.
Keep them out of public or internal dialing contexts. The bridge and approved owner extensions
use the same outgoing rules and gateway capacity. After installing files, restart Asterisk
while idle if transports changed. Recreate the bridge to load the same revision.

## Option 1: use the rendered files as your config

Best on a host or container that only runs this project.

```bash
./scripts/render-config.sh
# Stop if a backup already exists. Keep it intact for rollback.
sudo test ! -e /etc/asterisk.before-mcp-voice-calls || exit 1
sudo cp -a /etc/asterisk /etc/asterisk.before-mcp-voice-calls || exit 1
sudo test -s /etc/asterisk.before-mcp-voice-calls/asterisk.conf || exit 1
sudo install -m 640 -o root -g asterisk asterisk/etc/*.conf /etc/asterisk/
sudo install -d -o asterisk -g asterisk /var/lib/asterisk/db   # astdbdir; Asterisk won't start without it
sudo asterisk -rx "core restart when convenient"
```

Adjust the group to the user Asterisk runs as. Rendered files are mode 600. For a container, install copies with mode 640 and the container’s Asterisk group, then mount each copy read-only at
`/etc/asterisk/<name>`.

| Rendered file | What it sets |
|---|---|
| `asterisk.conf` | `astdbdir => /var/lib/asterisk/db` (see below); other paths use Asterisk defaults |
| `modules.conf` | Autoload, minus channel drivers that would listen on every interface (IAX2, DUNDi, UNISTIM) |
| `pjsip.conf` | Transports on `127.0.0.1:5060`, `HOST_LAN_IP:5060` and `HOST_LAN_IP:5070`; extensions 1001, 1003, 1005; includes the three files below |
| `pjsip_android_gw.conf`, `pjsip_ht813_gw.conf`, `pjsip_siperb.conf` | Optional trunks; empty stubs unless enabled in `.env` |
| `extensions.conf` | Dialplan: internal extensions, agent `1002`, gateway contexts, `[screened-ring]`, `[from-owner]`, `[owner-dialout]` |
| `http.conf`, `ari.conf` | ARI on `127.0.0.1:8088`, user `ARI_USER` |
| `websocket_client.conf`, `chan_websocket.conf` | Media connection `media_bridge` to `ws://127.0.0.1:9099/media` |
| `rtp.conf` | RTP 10000-10099, ICE and STUN (for Siperb) |

## Option 2: merge into an existing Asterisk

If Asterisk already runs other things, copy only what the bridge needs:

1. `http.conf`: enable the HTTP server on `127.0.0.1:8088`.
2. `ari.conf`: add the `[ARI_USER]` user with `ARI_PASSWORD`.
3. `websocket_client.conf`: add the `[media_bridge]` section (it holds `MEDIA_WS_PASSWORD`).
4. `chan_websocket.conf`: `control_message_format=json`.
5. `extensions.conf`: a route into the bridge, for example
   ```
   exten => 1002,1,Stasis(grok-bridge,inbound,${CALLERID(num)})
    same => n,Hangup()
   ```
   For screening on either gateway copy both `[screened-ring]` and `[screened-cancel]` and load `app_originate.so` for abandoned rings.
   For handoffs the bridge dials
   `Local/<HANDOFF_TARGET>@from-internal`, so that context must reach your phone.
   To [try your phone before voicemail](configuration.md#voicemail), copy the private
   `[voicemail-ring]` context from the rendered dialplan and load `func_cut.so`. This route also uses
   `HANDOFF_TARGET`. Keep the context separate from the ones your devices can dial directly.
   For [scheduled calls](configuration.md#inbound-schedules), also install the private `[scheduled-ring]`
   context and load `func_cut.so` and `func_logic.so`. Phone extensions in `[from-internal]` inherit
   `SCHEDULE_RING_SECONDS`. Use it for the inner `Dial` timeout on custom phones too.
6. PJSIP endpoints and trunks: copy the blocks you want from `pjsip.conf` and the gateway files, renaming
   transports if yours differ.

Keep the Stasis app name `grok-bridge`; the bridge registers under that name.

## Changing or adding extensions

For dashboard installations choose **Settings → Extensions**. Set the number people dial to
reach the assistant under **Call the assistant**. Add local phones or connect an account from
**SIP providers**. Allowing the assistant to call an extension and allowing a phone to dial
externally are separate choices. The echo test reserves `600`. Apply the revision and render as above.

For a file-based installation the agent's extension is defined in the dialplan. To change `1002`, edit the matching `exten` line under
`[from-internal]` in [extensions.conf.tmpl](../asterisk/templates/extensions.conf.tmpl). Keep the
`Stasis(grok-bridge,inbound,...)` step. Run `./scripts/render-config.sh`, install or merge the resulting
`extensions.conf` and run `./scripts/ast.sh "dialplan reload"`. Update any devices or tests that dial the old
extension. `AI_CALLER_ID_NUM` sets the caller ID the bridge supplies when dialling out.

### Add a registered phone

1. Copy an endpoint block (endpoint, auth, aor) in `asterisk/templates/pjsip.conf.tmpl` and change the number,
   `callerid` and password variable (e.g. `${SIP_1007_PASSWORD}`).
2. Add a matching `exten => 1007,1,Dial(PJSIP/1007,30)` line in `[from-internal]` in `extensions.conf.tmpl`.
3. Add `SIP_1007_PASSWORD=` to `.env` and to the key list in `scripts/init-env.sh`, then run `./scripts/init-env.sh`.
4. Optionally add the number to `ALLOWED_EXTENSIONS` (so `make_call` can dial it) and to [trusted callers](configuration.md#trusted-callers).
5. Render, install the files, and `module reload res_pjsip.so` plus `dialplan reload`.

Use `context=from-owner` for devices that may dial real-world numbers, `from-internal` for the rest.

## Hold music

Handoffs use the `ring` indication by default. For music, set `HANDOFF_WAIT_AUDIO=music`
and install files for Asterisk's default music-on-hold class. Without files callers hear silence.

```bash
./scripts/get-moh.sh                                   # downloads Asterisk's free opsound WAVs into asterisk/moh
sudo cp asterisk/moh/*.wav /var/lib/asterisk/moh/       # or mount asterisk/moh there in a container
sudo asterisk -rx "moh reload"
```

## Keep registrations across restarts

Asterisk stores registrations in astdb. If that is lost on restart (common in containers), each device stays
unavailable until its own re-register timer runs out. The rendered `asterisk.conf` sets
`astdbdir => /var/lib/asterisk/db`. Make sure that folder is on persistent storage (in a container, a volume) and
writable by the Asterisk user. **The folder must exist**: if it doesn't, Asterisk exits at start with
`ASTdb initialization failed`.

Note: some images ship `asterisk.conf` with `[directories](!)`, which marks the section as a template and makes
Asterisk ignore it. The rendered file uses a plain `[directories]` section. Check with
`asterisk -rx "core show settings" | grep -i astdb`.

The landline ATA trunk also caps its registration expiry at a few minutes, so it re-registers quickly after a
restart even without astdb.

## Check it

```bash
./scripts/ast.sh "pjsip show endpoints"
./scripts/ast.sh "ari show users"
./scripts/ast.sh "core show settings"      # ASTDB path
docker logs mcp-voice-calls-bridge | grep '\[ari\] connected'
```
