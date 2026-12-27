# Troubleshooting and FAQ

Useful commands:

```bash
docker compose ps
docker logs --tail 100 mcp-voice-calls-bridge
./scripts/ast.sh "pjsip show contacts"         # who is registered
./scripts/ast.sh "pjsip show registrations"    # outbound registrations (Siperb)
./scripts/ast.sh "core show channels"          # active calls
./scripts/ast.sh "pjsip set logger on"         # SIP trace in the Asterisk log; "off" to stop
docker logs -f <your asterisk container>   # or: journalctl -u asterisk
```

## Problems

**`render: X is empty`**: run `./scripts/init-env.sh` (fills generated secrets) or set the value in `.env`.

**Bridge exits at start**: configure `DASHBOARD_PORT` for first-time setup or supply both
`ARI_PASSWORD` and `MEDIA_WS_PASSWORD`. An existing `MCP_TOKEN` must have at least 32 characters.
Live voice requires `XAI_API_KEY`. The bridge logs the startup condition that needs attention.

**Bridge log shows `[ari] connect error`**: Asterisk isn't up, or `ARI_URL`, `ARI_USER` or `ARI_PASSWORD` don't match
the rendered `ari.conf` / `http.conf`. Re-render and restart Asterisk after changing them.

**Calling 1002 rings but there's no audio, or the call drops at once**: the media websocket. Check that
`websocket_client.conf` points at `ws://127.0.0.1:9099/media` with the same `MEDIA_WS_PASSWORD` the bridge has, and
that the bridge log doesn't show `rejected media connection with bad/missing credentials`.

**In mock mode nothing answers**: run `./scripts/set-mode.sh mock` to select mock mode and start both services.

**Softphone won't register**: it must reach `HOST_LAN_IP:5060`. Check the password, that `HOST_LAN_IP` is this
host's current address, and `pjsip set logger on`. A second device registering as the same extension replaces the
first (`max_contacts=1`); the test suite uses 1003 so it doesn't take over 1001.

**One-way or no audio on a device**: codecs must include PCMU or PCMA, and media encryption and ICE should be off on
LAN softphones.

**Siperb rings but there's no audio away from home**: UDP 10000-10099 must reach the host. Check
`pjsip show registrations` shows `Registered`, and that the Siperb app is in Proxy mode with transcoding off.

**After restarting Asterisk, devices show Unavailable**: without a persistent `astdbdir`, registrations are lost on
restart and each device re-registers only when its own timer expires. With `astdbdir` on persistent storage (see [asterisk.md](asterisk.md#keep-registrations-across-restarts)), they are kept.
The landline ATA re-registers within about two minutes because of its short expiry.

**Asterisk exits with `ASTdb initialization failed`**: the `astdbdir` folder (`/var/lib/asterisk/db`) is missing or
not writable by the user Asterisk runs as. Create it: `sudo install -d -o asterisk -g asterisk /var/lib/asterisk/db`.

**No hold music during handoff**. Set `HANDOFF_WAIT_AUDIO=music` and recreate the bridge. Run `./scripts/get-moh.sh`, copy the files to your Asterisk MOH folder (see [asterisk.md](asterisk.md#hold-music)) and run `moh reload`. Check
`./scripts/ast.sh "moh show classes"`.

**The agent rejects every call on a screened line.** Check [caller access](configuration.md#trusted-callers) and set `HOME_COUNTRY_CODE`
so national numbers match. If every call looks withheld, check caller ID detection on the ATA or whether
the Android gateway passes `P-Asserted-Identity`. Set `SCREENED_RING_EXTENSION` to ring a phone instead.

**`make_call` to a real number is refused**: both `ANDROID_GW_ENABLED` and `ENABLE_REAL_WORLD_DIALLING` must be `true`,
the number must be full `+E.164`, and it must not start with a `DENIED_PREFIXES` entry. `get_system_status` shows
the current state. Also check the selected line and its [country rules](configuration.md#mcp-gateway-policy).

**Webhooks don't arrive**: the bridge logs `[webhook] <call_id> ... failed: <reason>`. Check `CALL_WEBHOOK_URL` from
inside the host, and that the receiver verifies the signature format in [mcp.md](mcp.md#webhooks).

## FAQ

**Does it need Grok Bot?** No. Any MCP client that supports Streamable HTTP and bearer tokens can use it. Webhooks are
plain HTTPS POSTs.

**Can I use another voice API?** Not yet. The realtime client follows the xAI realtime API, which is close to other
OpenAI-Realtime-style APIs, so it's a reasonable contribution.

**Do I need my own Asterisk?** Yes, Asterisk is not bundled. See [asterisk.md](asterisk.md).

**Can I use a regular SIP trunk instead of a gateway?** Not out of the box. Add a PJSIP trunk and point
`ANDROID_GW_ENDPOINT` at it with `GW_DIAL_FORMAT=e164`, and route its inbound calls to `Stasis(grok-bridge,inbound,...)`.

**What does it cost?** Grok realtime voice is billed per minute of session; the defaults estimate $0.08 per minute.
Check current xAI pricing. Calls through your gateway cost whatever your line charges.

**Where are transcripts?** Use `get_call_transcript` with the call ID. New records live in
`data/voice.sqlite`. Files under `data/calls/` only reflect history before the [upgrade](setup.md#sqlite-upgrade-and-recovery).

**Can the agent dial emergency numbers?** The bridge only dials full `+E.164` numbers, which excludes short emergency
codes. Don't rely on this setup for emergency calls.
