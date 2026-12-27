# Apply dashboard settings

Choose one section in **Settings**. Search includes advanced controls and technical names.
Use **Reset** to restore the value shown on that control. Save applies
only the fields you edited. Keep secret inputs empty to leave credentials unchanged.

## Preferences

The dashboard stores bridge preferences in `data/voice.sqlite`. This includes names, voice,
language selection, greetings, disclosure text, voicemail, the transfer phone, system time limits,
shared schedules and their rules. A preference saved here takes precedence over an older `.env`
entry, including after a restart. See [configuration](configuration.md) for the full list.

The call service applies preferences when it can verify that there are no active calls or
phone channels. If the phone system is busy or unreachable, expand the pending notice and
choose **Apply preferences now** once it is idle. A restart also loads saved preferences.
Changes to contacts, caller access and instructions are available immediately.
The overview shows active routing. The simulator includes saved changes awaiting activation.

## Phones and assistant connections

The dashboard starts with accounts from the existing installation. It imports their settings
when you first edit equipment. Review the extensions and their permissions before installing.
An import includes configured accounts only. Add any extensions from a custom dialplan separately.
An unrestricted extension allowlist becomes individual permissions on imported extensions.

Gateways, SIP providers, extensions, assistant connections and outgoing policies are versioned
in `data/phone-system.sqlite`. It contains private account credentials. Keep the file owner-only
(mode 600) and out of exports. Repair or remove unfinished accounts before installation.
Changing a provider’s address or port clears the passwords of its linked extensions in the draft.
A new assistant URL needs its own credentials.

A saved draft can be simulated. The bridge and renderer use only the version selected by
`PHONE_SYSTEM_REVISION` in the host environment. Leave this value to the installer.
Incoming rules, the transfer destination and voicemail mode edited while a phone draft is pending
travel with it. Discarding that draft also discards those related changes.

## Installation and permissions

The dashboard also edits settings shared with the host or the phone system. These include
network addresses, passwords, updates, the external calling permission and screening. Saving them does not restart services or deploy phone system configuration.

Pending non-secret changes are stored in SQLite. Replacement credentials and private URLs
are staged separately in the owner-only `data/dashboard-pending.sqlite` until applied. Never
share this file. Old drafts remain readable. The dashboard never returns saved secrets.
Before activation, expand the pending notice and choose **Discard installation changes**
to remove the installation draft, including replacement credentials. Independent preferences stay.

1. Wait for calls to finish. On the bridge host, use Node 24 and the account owning `.env`
   and `data/`. In the project root, run `node scripts/apply-dashboard.ts`.
   It checks for conflicting edits, updates `.env` atomically and removes the applied draft.
   If a value differs, check local edits and Compose overrides before retrying.
2. For phone system changes, [render, install and reload Asterisk](asterisk.md).
   Use the same revision for the bridge and generated files. For a separate PBX, render on the
   installation host using the Linux PBX’s private address and matching media and ARI credentials.
   Transfer the rendered configuration privately. Keep the account database on the bridge host.
3. Recreate the service with `docker compose up -d --force-recreate bridge`.
   On macOS and Windows, include [both desktop overlays](dashboard.md).
   Check registrations and connectivity. If a port is published by Compose,
   update the published port on the host and keep the container port fixed.

A mixed edit must work both before and after host activation. If an edit relies on a
pending host value, activate the host change first.
