# Apply dashboard settings

Choose one section in **Settings**. Search includes advanced controls and technical names.
Change a value to see its built-in default and a reset option where available. Save applies
only the fields you edited. Keep secret inputs empty to leave credentials unchanged.

## Preferences

The dashboard stores bridge preferences in `data/voice.sqlite`. This includes names, voice,
languages, greetings, voicemail, the transfer phone, time limits, carrier prices, return numbers
and the answering schedule. A preference saved here takes precedence over an older `.env`
entry, including after a restart. See [configuration](configuration.md) for the full list.

The call service applies preferences when it can verify that there are no active calls or
phone channels. If the phone system is busy or unreachable, expand the pending notice and
choose **Apply preferences now** once it is idle. A restart also loads saved preferences.
Changes to contacts, caller access, instructions and phone names are available immediately.
The overview shows active routing. The simulator includes saved changes awaiting activation.

## Installation and permissions

The dashboard also edits settings shared with the host or the phone system. These include
network addresses, passwords, updates, permissions for paid calls, screening and external
integrations. Saving them does not restart services or deploy phone system configuration.

Pending non-secret changes are stored in SQLite. Replacement credentials and private URLs
are staged separately in the owner-only `data/dashboard-pending.sqlite` until applied. Never
share this file. Old drafts remain readable. The dashboard never returns saved secrets.
Before activation, expand the pending notice and choose **Discard installation changes**
to remove the whole installation draft, including replacement credentials. Saved preferences stay.

1. Wait for calls to finish. On the bridge host, use Node 24 and the account owning `.env`
   and `data/`. In the project root, run `node scripts/apply-dashboard.ts`.
   It checks for conflicting edits, updates `.env` atomically and removes the applied draft.
   If a value differs, check local edits and Compose overrides before retrying.
2. For phone system changes, [render, install and reload Asterisk](asterisk.md).
   For a separate PBX, update the corresponding settings on that host too.
3. Recreate the service with `docker compose up -d --force-recreate bridge`.
   On macOS and Windows, include [both desktop overlays](dashboard.md).
   Check registrations and connectivity. If a port is published by Compose,
   update the published port on the host and keep the container port fixed.

A mixed edit must work both before and after host activation. If an edit relies on a
pending host value, activate the host change first.
