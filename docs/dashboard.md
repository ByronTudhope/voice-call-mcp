# Voice Calls dashboard

The [dashboard](http://127.0.0.1:8789/) listens on this computer by default.
For first-time setup on native loopback, set `DASHBOARD_PORT` and open the dashboard to choose
an administrator password. You can also set an initial `DASHBOARD_PASSWORD` before starting
the bridge. Use a configured password for Docker Desktop, LAN access or HTTPS proxy access.
The bridge saves a password verifier. For later changes, open **Settings → Dashboard access →
Change password**. On Linux, development and beta accept `admin` only on loopback when no
password has been set. Use at least 12 characters for local access or 16 with a private HTTPS
proxy. Use separate dashboard and MCP credentials.

On a trusted private Linux network, set your password and enable **Settings → Dashboard →
Allow access on the local network** on any release channel. This moves the listener to
`http://<HOST_LAN_IP>:8789/`. Local HTTP is unencrypted. To configure it during installation,
set `DASHBOARD_LAN_ENABLED=true` and a private IPv4 address in `HOST_LAN_IP`. Change the
port with `DASHBOARD_PORT`. [Apply dashboard changes](dashboard-settings.md) when idle.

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
Changing the password ends the current session. The private `access.sqlite` database contains
the password and client token verifiers and stays outside ordinary configuration exports.

With the listener on loopback, another device can use SSH forwarding or a private HTTPS reverse proxy.
For a proxy set `DASHBOARD_ORIGIN` to the exact private origin, such as `https://calls.example.test`,
without a trailing slash. Preserve the original Host header and serve from the root path. The dashboard
then accepts only that origin and sets a secure cookie. Forward WebSocket upgrades on
`/api/live` for live changes. Keep MCP authentication separate.

## Everyday use

- **Overview** shows recent calls, phone and gateway status, and how incoming calls will be handled now.
  Select a phone to rename it or edit its extension. Secure WebSockets on
  HTTPS and server-sent events on local HTTP signal changes without carrying call details.
  The dashboard also checks every 30 seconds for
  time-based changes and registrations. An unavailable reading shows when the phone was last seen.
- **Check for updates** checks the active release channel against GitHub. It does not install anything.
  The installed version comes from the last [host check](updates.md). Local builds may have no
  comparable revision. Run another host check after replacing the image manually.
- **Call history** filters as you type. Search by name, number or call ID, choose a period,
  direction, gateway or status and select a column heading to sort. Select a call for more detail.
  Use **Add contact** to save an unfamiliar number. Both directions use current contact names.
- **Expected calls** admits a number or all current numbers on one contact through screening
  for three days unless you choose another deadline. A matching phrase is optional for calls
  you add here. Without one, the assistant uses the instructions after the matching caller speaks.
  Use a phrase for sensitive requests. Caller ID alone does not prove identity.
  Removed numbers stop matching. Edit and save the request to include newly added numbers.
  Open the request to edit it or close it as handled or cancelled. Closing also ends any active
  assistant call using the request. [Automated callbacks](mcp.md#return-call-tasks) still require
  the original number and a phrase.
- **Contacts** manages caller access per number. Contact only keeps screening in place.
  Trusted bypasses screening. Reserve Owner for your own personal numbers.
  Caller ID can be spoofed. Verify sensitive requests separately. Review proposed notes before saving.

## Configuration

The first start with the dashboard enabled imports the current trusted list and existing
prompt files into SQLite. Changes to those source files subsequently have no effect on
the imported records. Manage access in **Contacts** and prompts in **Instructions**.
Review old entries before upgrading. Keep your installation files private.

- **Schedules** stores named hours. Add weekdays, specific dates or several periods for a split shift.
  **Use in routing** links a schedule to a gateway. Edits affect every linked rule.
- **Call routing → Incoming** lets you choose a gateway, set regular answering and add rules for
  saved schedules. Ring a specific extension, choose what happens if nobody answers, or go straight
  to the assistant or voicemail. Under **Edit screening**, use the shared setting or choose a phone
  or busy signal for unknown callers on that gateway. Screening runs before the assistant or voicemail
  answers. A rule that rings a phone still rings it first. Test a caller type against a schedule or a date in the configured
  time zone. Individual dates take priority over date ranges, then weekly hours.
- **Call routing → Outgoing** selects a gateway or compares prices on available gateways. Test a
  number without placing a call. If external calling is off, the test assumes the configured
  outgoing gateways are available. Each gateway has its own limits, prices and restrictions.
- **Settings → Gateways** connects Android phones and landline adapters. Give each a name and a
  separate sign-in. Turn incoming and outgoing calls on independently. External calls also need
  the installation-wide permission.
- **Settings → Extensions** manages local phones and provider accounts, including Siperb.
  Add the server under **SIP providers** first. Choose a transfer phone in **Call transfers**.
  With no phone selected, transfers are off.
- **Settings → Assistants** groups notifications and assistant access. Each connection needs a
  compatible webhook. Assign it in a gateway or use it for unassigned calls. Each call sends
  events to at most one connection. Sharing transcripts is a separate choice per connection.
- **Settings → Dashboard** follows your browser’s date and time preferences unless you choose
  a region. Date entry controls follow the browser or operating system.
- **Instructions** separates answering guidance, standing instructions, operator replies
  and the advanced conversation template. Keep private background out of global instructions.
- **Settings** groups controls by task. Use search to find advanced settings.
  See [how changes take effect](dashboard-settings.md).

## Local preview

For running the normal bridge on this Mac with a separate data directory, see [dashboard on macOS](local-dashboard.md).

With Node 24 and the bridge dependencies installed, run `node test/dashboard-preview.ts` in
`bridge/`. Open [the loopback preview](http://127.0.0.1:48879/) and use `admin`.
The preview creates disposable sample data and simulated phones. It has no PBX, MCP server,
voice session or webhook connection. The update button checks the public GitHub repository.
Use synthetic details only. Stop with Ctrl+C to remove the disposable data.
