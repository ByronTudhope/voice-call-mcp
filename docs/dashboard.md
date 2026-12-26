# Voice Calls dashboard

The dashboard is off by default. Use [Tailscale Serve](#tailscale-serve) or set `DASHBOARD_PASSWORD` in the bridge host’s private `.env` to a
unique password of at least 16 characters. Keep it separate from `MCP_TOKEN`. Recreate the bridge
when calls are idle. On Linux run `docker compose up -d --build bridge`, then visit
[the dashboard](http://127.0.0.1:8789/). Set `DASHBOARD_PORT` to change the port.

On [Docker Desktop](desktop.md), add the dashboard overlay when starting or recreating the stack.

```bash
docker compose -f docker-compose.yml -f compose.desktop.yml -f compose.desktop-dashboard.yml --profile mock up -d --build
```

The overlay publishes only on host loopback. Use it with the Desktop network, never on Linux host
networking. Leave the container-only `DASHBOARD_DESKTOP` flag out of `.env`.
The [updater](updates.md) preserves the overlay with `--layout desktop`. During an update,
the dashboard pauses edits until the bridge is ready.

## Access

Password sessions last 30 minutes. Signing in replaces the previous session. Sign out on shared
devices. Anyone with the password can see call content and edit routing. Keep this port private.

For another device, use SSH local forwarding to the same loopback port or a private HTTPS reverse proxy.
For a proxy set `DASHBOARD_ORIGIN` to the exact private origin, such as `https://calls.example.test`,
without a trailing slash. Preserve the original Host header and serve from the root path. The dashboard
then accepts only that origin and sets a secure cookie. Keep MCP authentication separate.

### Tailscale Serve

On a trusted Linux host, [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve#identity-headers)
can authenticate one administrator on every request. Leave `DASHBOARD_PASSWORD` empty. Set these
values in `.env` using your exact Tailscale login and the host's HTTPS address.

```dotenv
DASHBOARD_TAILSCALE_USER=owner@example.com
DASHBOARD_ORIGIN=https://calls.example.ts.net
```

When switching from password access in Settings, select **Clear saved value** under Dashboard password
and enter both Tailscale settings in the same edit. [Apply the changes](dashboard-settings.md) on the host.

Recreate the bridge when idle and run `tailscale serve --bg --https=443 http://127.0.0.1:8789`
on the same host. Open the HTTPS address from an untagged device signed into that account.
Access follows the device's Tailscale session. The dashboard does not issue a password cookie.

Keep the backend on loopback. Only use this mode with Serve as the sole proxy and with trusted
local processes. A process that connects directly on the host can supply its own identity header.
Do not put another proxy in front of this port or publish it through Docker Desktop.

## Controls

- **Overview** shows Asterisk connectivity and PJSIP endpoint states. Samples refresh every 15 seconds.
  A stale reading means the last refresh failed. Check Asterisk before relying on an old registration.
  After a successful [update check](updates.md), it also shows the time, release track and revisions
  that the host compared. Changing tracks in Settings takes effect on the next check after applying `.env`.
- **Call history** searches by name, number or call ID. Select a call for its transcript, context,
  questions, transfer status and costs. Follow the links to a saved contact or a callback.
- **Callbacks** shows deadlines and active tasks. Complete or cancel a task to stop the agent using it.
  Closed tasks retain their call links. Their private details drop out of the task view.
- **Phone book** lets you manage people and businesses and review suggestions. File-managed trust and
  owner status remain separate. See [Phone book](configuration.md#phone-book).
- **Routing** previews a draft without making calls. Incoming previews take your device’s date and time
  and show the corresponding owner time, winning rule and callback exception. Check the day when the two
  zones differ. Outgoing previews use current endpoint availability, country rules and draft rates.
- **Prompts** saves the base prompt, operator rules and standing context in SQLite. Prompt edits
  supersede the corresponding Markdown files. Active calls retain their original base prompt.
- **Settings** searches all groups by name or environment key. Review the
  [steps to apply settings](dashboard-settings.md) after saving. Asterisk changes also require the
  rendered configuration on the PBX host.
