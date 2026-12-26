# Apply dashboard settings

The dashboard validates the whole draft before saving. Previewing routes or prices leaves the bridge
unchanged. Passwords, tokens, API keys, webhook secrets and service URLs are write-only. Leave secret
inputs untouched to keep the configured values.

- Preferences without an environment override are saved in SQLite for the next bridge start.
- An explicit environment value wins, even for a preference. Changes to these values, credentials
  and deployment settings are staged in `data/dashboard-pending.json`. This private file can contain
  replacement secrets. Keep it out of logs, source control and support requests.
- A rejected edit leaves the existing settings in place. A mixed edit must work both before and after
  the host changes. If preferences depend on a new environment value, apply that value first.

When the dashboard reports pending environment changes, run the following from the project root
on the bridge host with Node 24. Use the account that owns `.env` and `data/`.

```bash
node scripts/apply-dashboard.ts
```

The command checks for conflicting edits and replaces `.env` atomically. It removes the staged file
on success. If a value differs from the running bridge, check local edits and Compose overrides before
retrying. To discard a stale environment draft, remove only `data/dashboard-pending.json` while
the bridge is stopped. This leaves saved SQLite preferences intact.

Finish active calls before recreating the bridge with `docker compose up -d --force-recreate bridge`.
On macOS and Windows, include [both desktop overlays](dashboard.md) when recreating the bridge.
For a host port set by Compose, change the published port in the host file and keep the container port fixed.
When a change affects Asterisk,
[render, install and reload its configuration](asterisk.md) before reconnecting. For a separate PBX,
update the corresponding settings on that host too. The dashboard never deploys PBX files or restarts
services. Check registrations and connectivity after the change.
