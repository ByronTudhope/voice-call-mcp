# Phones and gateways

Use [Settings](dashboard.md#configuration) to add phones and gateways independently. A gateway
is the connection carrying external calls. Give each mobile phone or landline adapter a unique
sign-in and set its incoming and outgoing permissions. Add a Siperb or TLS server under
**SIP providers**, then create its account in **Extensions**. Accounts sharing a server IP
need a provider that returns the SIP registration line parameter. Apply the [phone profile](dashboard-settings.md)
and install the generated files before trying to register the devices.

The following names, numbers and environment flags describe the supplied file-based setup.

| Extension / endpoint | What | Context | Transport |
|---|---|---|---|
| `1001` | Softphone on the LAN | `from-internal` (internal calls only) | `HOST_LAN_IP:5060` UDP/TCP |
| `1002` | The voice agent (dialplan only, not a device) | | |
| `1003` | Automated test phone used by `bridge/test` | `from-internal` | `127.0.0.1:5060` UDP |
| `1005` | Owner device on the LAN (desk phone, smart display) | `from-owner` (can dial out) | `HOST_LAN_IP:5060` UDP/TCP |
| `1006` | [Siperb](https://www.siperb.com) app with push and CallKit | `from-owner` | outbound TLS to Siperb |
| `600` | Echo test | | |
| `ht813-gw` | Landline ATA trunk | `from-ht813-gw` | `HOST_LAN_IP:5070` UDP/TCP |
| `android-gw` | Android cellular gateway trunk | `from-android-gw` | `HOST_LAN_IP:5070` UDP/TCP |

Each endpoint allows one registered contact (`max_contacts=1`); a new registration replaces the old one.
To change or add extensions, see [asterisk.md](asterisk.md#changing-or-adding-extensions).

## Softphones

Any SIP softphone works (Linphone, Zoiper, a desk phone). Settings for `1001` or `1005`:

| Setting | Value |
|---|---|
| Username | `1001` (or `1005`) |
| Domain / server | `HOST_LAN_IP:5060` |
| Password | `SIP_1001_PASSWORD` (or `SIP_1005_PASSWORD`) from `.env` |
| Transport | UDP or TCP |
| Codecs | G.711 u-law and a-law (PCMU/PCMA) |
| Media encryption, ICE | Off |

Read a password without printing the rest of the file: `grep ^SIP_1001_PASSWORD= .env`. The softphone must be on the
same LAN as the host. For phones away from home, use Siperb (below) or your VPN.

Check registrations with `./scripts/ast.sh "pjsip show contacts"`.

## Siperb

[Siperb](https://www.siperb.com) is a SIP service with a mobile app that does push notifications and iOS CallKit,
so calls ring like normal phone calls even when the app is closed. It's the recommended way to take calls on your
phone away from home. Here it is used only for signalling and push; audio goes directly between
the phone and Asterisk, with transcoding off.

How it connects: Asterisk registers **outbound** to Siperb's SBC over TLS (`siperb-reg`, every 120 seconds). Nothing
connects in for signalling, and after an Asterisk restart the registration is back within seconds.

1. In Siperb, create an **Inbound Registration** connection. Note the SBC hostname, its IP, and the username and password.
2. In the Siperb app, use **Proxy** mode with **transcoding off**.
3. In `.env`:
   ```
   SIPERB_ENABLED=true
   SIPERB_HOST=<sbc hostname>
   SIPERB_SBC_IP=<sbc ip>
   SIPERB_USERNAME=<username>
   SIPERB_PASSWORD=<password>
   ```
4. Run `./scripts/render-config.sh` and [install or merge](asterisk.md) the changed files into your Asterisk
   configuration. Run `./scripts/ast.sh "module reload res_pjsip.so"`. Reload the dialplan if it changed.
5. When no calls are in progress, run `docker compose up -d bridge` to pick up the new settings.
   Check that `./scripts/ast.sh "pjsip show registrations"` shows `siperb-reg` as `Registered`.
6. From the app, dial the agent's extension (`1002` in the supplied dialplan). In mock mode, listen for test
   tones. From another extension, dial `1006` to confirm the app rings.

With `SIPERB_ENABLED=true`, an allowlisted MCP call to `1006` also uses this dialplan route. At most two calls at a time go through the Siperb endpoint (`GROUP` limit in
`extensions.conf`). Calls placed from the app use `from-owner`.

Notes:

- The SBC's certificate is issued for its hostname, so the config always uses `SIPERB_HOST` in URIs, never the IP.
- The endpoint is WebRTC (`webrtc=yes`): DTLS-SRTP, ICE, rtcp-mux, codecs Opus and G.711. `rtp.conf` enables ICE and
  STUN so Asterisk can offer its public address, which works with a dynamic IP.
- For audio to work when the phone is off your network, the RTP range (UDP 10000-10099) must reach the host. See
  [networking.md](networking.md).
- To ring the app for transfers, choose that extension in **Call transfers**. Without a target, transfers are off.

## Landline ATA (Grandstream HT813)

An FXO ATA connects an analogue landline to Asterisk. The config is written for the Grandstream HT813 and should work
with similar devices that register as a SIP account.

Check the [Grandstream HT813 specifications](https://www.grandstream.com/products/gateways-and-atas/analog-telephone-adaptors/product/ht813).
The hybrid model has an FXS port and an FXO port. Use the FXO port for a landline.

Wiring: the HT813's **FXO** port to the landline socket (or your fibre box's phone port), and its **WAN** port to your
LAN. Give it a DHCP reservation.

In `.env`:

```
HT813_GW_ENABLED=true
HT813_GW_USERNAME=ht813-gw
HT813_GW_PASSWORD=<generated by init-env.sh>
# for outbound calls over the landline:
ANDROID_GW_ENABLED=true
ENABLE_REAL_WORLD_DIALLING=true
ANDROID_GW_ENDPOINT=ht813-gw
GW_DIAL_FORMAT=pstn
HOME_COUNTRY_CODE=<your code>
```

On the HT813 (web UI on its LAN address), configure the FXO account:

- SIP server: `HOST_LAN_IP:5070`; user ID and authenticate ID `ht813-gw`; password `HT813_GW_PASSWORD`.
- Forward incoming PSTN calls to extension `1002` (the agent). Calls arrive in `[from-ht813-gw]`.
- Codecs: PCMU / PCMA.
- Make sure caller ID detection is set for your country, or every call shows as withheld.

How it behaves:

- The HT813 puts the caller ID in the SIP From user, so Asterisk identifies the trunk by its auth username
  (`identify_by=username,auth_username`).
- The trunk's AOR limits the registration expiry to 120 to 180 seconds (`default_expiration`, `maximum_expiration`),
  so after an Asterisk restart the ATA re-registers within about two minutes instead of waiting for a long timer.
- Screening: with `INBOUND_SCREENING=true` (default for both gateways), trusted numbers and expected calls can reach the agent.
  Others ring `SCREENED_RING_EXTENSION` for 30 seconds (the ATA only picks up the line if someone answers), or get
  `486 Busy` if it's empty. Busy and timeout results produce a `missed_call_screened` webhook.
  For callers who hang up during ringing, install the updated [screening contexts](asterisk.md#option-2-merge-into-an-existing-asterisk).
- Outbound: `+CC...` numbers are sent as `0...` for your home country and `00CC...` for others.

To test screening without a real call: `./scripts/ast.sh "channel originate Local/<number>@test-landline-in application Wait 35"`.

## Android gateway

### Voice Calls MCP Gateway

The dedicated Android app pairs directly with an installed Android gateway.
Use a dedicated Android 12+ phone with one active SIM on the same trusted
private network as the server. Stop other gateway apps using the same SIP account
before enabling call access. Asterisk accepts one registration per gateway.

1. Add an Android gateway in **Settings → Gateways**, choose the incoming and
   outgoing permissions and apply the phone configuration. For an existing
   gateway, keep its account and routing.
2. Choose **Android app → Generate pairing code**. Scan the QR in **Voice Calls MCP
   Gateway**, or enter the endpoint and pairing key manually on the phone.
   The code expires in five minutes and works once. It authorises just this
   gateway. Never send the QR or key to someone else.
3. Confirm the server address on the phone. Allow the requested phone,
   microphone and notification permissions. The QR pairs the dashboard.
   Android separately requires approval to start the helper that routes
   cellular audio. This approval grants the app local debugging privileges.
4. Tap **Open Wireless debugging** in the app. If Developer options opens,
   switch on **Wireless debugging** for your trusted Wi-Fi network, then tap
   the words **Wireless debugging** to open that page. Select **Pair device
   with pairing code**. Leave the Android pairing window open.
5. With Android’s pairing dialog still open, enter the six digits in your
   trusted local dashboard under **Android app → Finish call access** and
   select **Pair on phone**. This field appears only during the three-minute
   setup started on the paired phone. The bridge holds the code in memory
   until the device collects it or 30 seconds pass. The phone connects to
   its own debugging service. The dashboard cannot execute ADB commands.
   To keep the code entirely on the phone, expand the **Pair this phone**
   notification and tap **Enter code** instead. If automatic discovery
   fails, include the pairing port from the same window.
   Once **Call access started** appears you can
   turn Wireless debugging off. After a reboot you may need to turn it on again.
   No computer or separate app is needed. Root and an existing Shizuku service
   are optional launch methods under **Gateway settings → Advanced call access**.
6. Keep the app running with unrestricted battery use. **Android app online**
   means the phone is checking in, even when it has no SIM. Overview shows
   the carrier, voice network, signal strength and roaming when reported by
   the phone. Select the app status for details. Check **Call access**, **Cellular** and
   **SIP** before relying on the line. Actual call audio depends on device firmware.

The two interception switches sync in both directions. Turn both off to use
the normal dialer while keeping the phone paired. The installed gateway's
permissions still take precedence. When incoming interception is active and
the call helper is running, the app declines incoming calls if the PBX is
unavailable. Personal calls placed with the phone’s dialer stay local.

**Reset gateway** removes the saved pairing on the phone. If the phone is offline,
also choose **Revoke paired phone** in the dashboard. Revocation ends management
access. Rotate the installed SIP password if you lose a device. Standalone manual
SIP setup is available without dashboard sync.

The phone pins a private HTTPS certificate for pairing and settings. Keep TCP
8791 local. On a native Linux host, the listener defaults to `HOST_LAN_IP`.
For a separate PBX set `ANDROID_GATEWAY_HOST` to the bridge's private IPv4
address. `ANDROID_GATEWAY_BIND` and `ANDROID_GATEWAY_PORT` override the listener
address and port. The desktop manager forwards port 8791 on the selected private
phone address. The dashboard and MCP ports can stay on loopback. SIP and RTP
use the existing unencrypted LAN transports. Do not expose them to the internet.

### Alternative setup with Voice SIP Agent

An Android phone with a SIM can act as a SIP-to-cellular gateway using
[Voice SIP Agent](https://github.com/sparkcyf/android-voice-sip-agent) (`android-voice-sip-agent`). It needs Android
11+ (arm64) and no root. It handles one call at a time. Read its README too: it relies on undocumented Android
behaviour and audio routing varies by vendor.

### On the phone

1. **Developer options**: Settings > About phone > tap Build number seven times. Then enable **USB debugging**
   and **Wireless debugging** in Settings > System > Developer options.
2. **Shizuku**: install [Shizuku](https://shizuku.rikka.app/guide/setup/) and start it with wireless debugging (on the
   phone) or `adb` (from a computer). Voice SIP Agent uses it for call-audio access, so no root is needed.
   **Shizuku must be started again after every reboot.**
3. **Install Voice SIP Agent** from its [releases](https://github.com/sparkcyf/android-voice-sip-agent/releases)
   (it isn't on Google Play). Open it, tap **Grant Shizuku** in **Health** and allow access.
4. **Permissions**: allow every permission the app asks for. The privileged ones (call-audio access, appops) are
   set up through Shizuku when you tap Grant Shizuku. With takeover on, it works alongside your dialer as a
   companion app (on Android 11 it becomes the default dialer).
5. **Battery**: set Voice SIP Agent and Shizuku to **Unrestricted** (Settings > Apps > the app > Battery) so Android
   doesn't stop them overnight. Over adb: `adb shell dumpsys deviceidle whitelist +io.github.sparkcyf.voicesipagent`.
   Some vendors (Xiaomi, Samsung, OnePlus) have extra auto-start or sleeping-apps settings; allow both apps there too.
6. **Settings tab**: PBX host `HOST_LAN_IP`, port `5070`, transport `tcp` (large INVITEs can fragment over UDP), user
   `ANDROID_GW_USERNAME`, password `ANDROID_GW_PASSWORD`, cellular inbound target `1002`. Tap **Save & apply**, then
   turn on **Take over calls**.
7. If the other side can't hear, set **Cellular audio** to **Direct telephony** (see the app's troubleshooting).
8. Give the phone a DHCP reservation and keep it on Wi-Fi and charging.

### On the server

In `.env`: `ANDROID_GW_ENABLED=true` (and `ENABLE_REAL_WORLD_DIALLING=true` for outbound calls), then render and
reload. `./scripts/ast.sh "pjsip show contacts"` should show `android-gw` as `Avail`.

The app passes the real caller number in `P-Asserted-Identity` (the trunk trusts it). A withheld number arrives as
the trunk user name and is treated as anonymous. Real-world calls through the gateway use
`ANDROID_GW_ENDPOINT=android-gw` and `GW_DIAL_FORMAT=e164`. The app always refuses emergency numbers.

Android and landline calls share `INBOUND_SCREENING` (on by default). Add
[trusted numbers](configuration.md#trusted-callers) before your first incoming call.
Unknown or withheld callers get `486 Busy` unless you set `SCREENED_RING_EXTENSION` to ring a phone
for 30 seconds. If you change that extension, render and reload the
[screening contexts](asterisk.md#option-2-merge-into-an-existing-asterisk).

### Controlling the phone over USB

A spare gateway phone is easiest to manage from the server or another computer over USB, without touching the screen.

- **adb**: install Android platform tools (`apt install adb`, or `brew install android-platform-tools`), plug the phone
  in, and accept the **Allow USB debugging** prompt with **Always allow from this computer**. `adb devices` lists it.
  With several devices, add `-s <serial>` to each command.
- **Configure the app over adb** (no screen needed). Its control receiver only accepts the shell user:
  ```bash
  R=io.github.sparkcyf.voicesipagent/io.github.sparkcyf.voicesipagent.app.AdbControlReceiver
  adb shell am broadcast -n $R --es op provision --es server <HOST_LAN_IP> --ei port 5070 \
    --es transport tcp --es user android-gw --es password "'<ANDROID_GW_PASSWORD>'" --es target 1002
  adb shell am broadcast -n $R --es op status                    # one-line summary
  adb shell am broadcast -n $R --es op takeover --ez on false    # rollback: stop bridging calls
  ```
  The password ends up in your shell history; clear it afterwards or type it from a variable.
- **Start Shizuku after a reboot** over USB: `adb shell sh /sdcard/Android/data/moe.shizuku.privileged.api/start.sh`
  (the path Shizuku shows in its own "Start via adb" instructions; use that if it differs).
- **See and drive the screen**: [scrcpy](https://github.com/Genymobile/scrcpy) mirrors the phone and lets you use it
  with mouse and keyboard (`scrcpy`, or `scrcpy --no-audio`). For scripted UI steps, `adb shell input tap X Y`,
  `adb shell input keyevent KEYCODE_WAKEUP` and `adb shell uiautomator dump` work without extra tools. An agent can
  drive the phone the same way.
- **Unattended use**: an always-on gateway works best with the screen lock set to None and adb authorisation not
  expiring (Developer options > Disable adb authorization timeout). Leave "Stay awake" off so the screen can sleep;
  send `KEYCODE_WAKEUP` before UI steps.

Only do this on a phone dedicated to the gateway: no screen lock and permanent adb access give full control to anyone
with physical or USB access.

### Keeping an existing PBX

Keep local device definitions, authentication, network ACLs and registration storage on the PBX.
For example, an existing monitor on extension `2003` needs its own authenticated PJSIP endpoint
and a matching `Dial(PJSIP/2003,30)` route in `from-internal`. Keep any video codec and device
address restrictions in that endpoint. Only add the extension to `ALLOWED_EXTENSIONS` if the
assistant should be able to call it.

When migrating, merge the `screened-ring` hangup handler and `screened-cancel` context from the
template while preserving the local ring group. Keep the PBX's premium prefix rules in sync with
`DENIED_PREFIXES`. For `HOME_COUNTRY_CODE=971`, owner devices can also dial domestic numbers
starting with 971 and eight or nine subscriber digits. MCP still requires full +E.164 for external calls.
