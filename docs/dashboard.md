# Voice Calls dashboard

On Linux, `UPDATE_TRACK=development` and `UPDATE_TRACK=beta` start the [dashboard](http://127.0.0.1:8789/)
with the default password `admin`. To open it from another device on a trusted LAN, set
`DASHBOARD_LAN_ENABLED=true` in `.env`. Visit `http://<HOST_LAN_IP>:8789/` using the bridge's
private IPv4 address. This moves the listener from loopback to that address. HTTP is unencrypted.

Stable, Docker Desktop and HTTPS proxies require a separate `DASHBOARD_PASSWORD`. Set a unique
password of at least 16 characters to enable access there or override the development default.
Keep it separate from `MCP_TOKEN`. Set `DASHBOARD_PORT` to change the port. On Linux, apply changes
when idle with `docker compose up -d --build bridge`.

On [Docker Desktop](desktop.md), add the dashboard overlay when starting or recreating the stack.

```bash
docker compose -f docker-compose.yml -f compose.desktop.yml -f compose.desktop-dashboard.yml --profile mock up -d --build
```

The overlay publishes only on host loopback. Use it with the Desktop network, never on Linux host
networking. Leave the container-only `DASHBOARD_DESKTOP` flag out of `.env`.
The [updater](updates.md) preserves the overlay with `--layout desktop`. During an update,
the dashboard pauses edits until the bridge is ready.

## Access

One administrator session lasts 30 minutes. Signing in replaces the previous session. Sign out on shared
devices. Anyone with the password can see call content and edit routing. Keep this port private.

With the listener on loopback, another device can use SSH forwarding or a private HTTPS reverse proxy.
For a proxy set `DASHBOARD_ORIGIN` to the exact private origin, such as `https://calls.example.test`,
without a trailing slash. Preserve the original Host header and serve from the root path. The dashboard
then accepts only that origin and sets a secure cookie. Forward WebSocket upgrades on
`/api/live` for live changes. Keep MCP authentication separate.

## Everyday use

- **Overview** shows recent calls, phones and what would happen to incoming calls now.
  Select a phone to rename it. The name stays local to the dashboard. Secure WebSockets on
  HTTPS and server-sent events on local HTTP signal changes without carrying call details.
  The dashboard also checks every 30 seconds for
  time-based changes and registrations. An unavailable reading shows when the phone was last seen.
- **Check for updates** checks the active release channel against GitHub. It does not install anything.
  The installed version comes from the last [host check](updates.md). Local builds may have no
  comparable revision. Run another host check after replacing the image manually.
- **Call history** filters as you type. Search by name, number or call ID, choose a period,
  direction or status and select a column heading to sort. Select a call for more detail.
  Use **Add contact** to save an unfamiliar number. Both directions use current contact names.
- **Expected calls** lets a number through screening for a limited time. Select **Expect a call**
  and enter a distinctive phrase, what the assistant can do and what needs your approval.
  The window starts immediately and defaults to 72 hours. The assistant needs a matching
  number and spoken phrase before it can use the task details. The [usual callback rules](mcp.md#return-call-tasks)
  still apply. Closing a request stops any active assistant call using it.
- **Contacts** manages caller access per number. Contact only keeps screening in place.
  Trusted bypasses screening. Reserve Owner for your own personal numbers.
  Caller ID can be spoofed. Verify sensitive requests separately. Review proposed notes before saving.

## Configuration

The first start with the dashboard enabled imports the current trusted list and existing
prompt files into SQLite. Changes to those source files subsequently have no effect on
the imported records. Manage access in **Contacts** and prompts in **Instructions**.
Review old entries before upgrading. Keep your installation files private.

- **Call routing → Who answers** shows the regular answering policy and exceptions. Try a line,
  caller type and time to see the result. The time picker uses your device’s time zone.
  The result shows the schedule’s local time. Specific dates beat date ranges and weekly rules.
- **Which line to use** lets you select a preferred outgoing line or compare prices on idle
  lines. Connect an Android phone or a landline adapter under **Phone lines**.
  Siperb is a phone for transfers. Check a destination without dialling it.
- **Instructions** separates answering guidance, standing instructions, operator replies
  and the advanced conversation template. Keep private background out of global instructions.
- **Settings** groups controls by task. Use search to find advanced settings.
  See [how changes take effect](dashboard-settings.md).

## Local preview

With Node 24 and the bridge dependencies installed, run `node test/dashboard-preview.ts` in
`bridge/`. Open [the loopback preview](http://127.0.0.1:48879/) and use `admin`.
The preview creates disposable sample data and simulated phones. It has no PBX, MCP server,
voice session or webhook connection. The update button checks the public GitHub repository.
Use synthetic details only. Stop with Ctrl+C to remove the disposable data.
