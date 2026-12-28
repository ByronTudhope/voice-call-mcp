# Apply dashboard settings

Choose one section in **Settings**. Search includes advanced controls and technical names.
Use **Reset** to restore the value shown on that control. Save applies
only the fields you edited. Keep secret inputs empty to leave credentials unchanged.

## First phone setup

Adding an extension opens **Connection details**. To see them again, select the phone in **Overview**, **Phone server/PBX** or **Extensions**. For a local extension on managed Asterisk, use the extension number for both username and authentication ID, the extension password, and UDP on port 5060. Leave registrar and proxy overrides blank. Apply pending changes before signing in. Provider extensions use the provider’s app.

On desktop installations, **Agent connections → Shared MCP settings** shows the MCP endpoint published by the manager. Applying phone settings leaves separate host changes untouched.

Choose **Phone server/PBX** and enter the Asterisk address and account. Save phone settings as you go. Under **Saved changes**, check the new values and the devices being added, changed or removed. Passwords and keys show only their status. Use **Undo** beside an individual change or **Apply configuration** to install the draft. Device setup shows the address the phone can reach. Use **Settings → Schedules** to define hours and **Call routing** to set priority or match outside those hours.

## Preferences

The dashboard stores bridge preferences in `data/voice.sqlite`. This includes names, voice,
language selection, greetings, disclosure text, voicemail greetings and timing, the transfer phone, system time limits,
shared schedules and their rules. A preference saved here takes precedence over an older `.env`
entry, including after a restart. See [configuration](configuration.md) for the full list.

The call service applies preferences when it can verify that there are no active calls or
phone channels. If the phone system is busy or unreachable, open **Phone server/PBX** and
choose **Apply preferences** once it is idle. A restart also loads saved preferences.
Changes to contacts, caller access and instructions are available immediately.
The overview shows active routing. The simulator includes saved changes awaiting activation.

## Assistant and voice accounts

Open **Settings → Assistant settings** to edit the name, voice, languages, greetings, AI disclosure
and instructions together. Choose **Save changes** once. The private background is only for
outgoing calls identified as calls to you. Operator replies and the conversation template are under
**Advanced** in Instructions.

**Call routing** controls when the assistant answers. There is no assistant picker when you create
a gateway or rule. Existing installations keep any explicit route assignments and their access limits.
The dashboard edits the previously shared assistant, or the installation’s assistant if none was selected.
Other saved profiles remain in SQLite.

Under **Voice providers**, manage service credentials and voice presets. Provider keys are stored in
the private `voice-keys.sqlite` file, separately from call history. Set the default notification recipient
in **Agent connections**. Each gateway can choose another recipient or disable notifications.

## Phones and agent connections

Under **Extensions**, choose **Contact** to link an existing entry or create a person or business with the extension number. This does not grant caller access. The number stays in Contacts if the phone draft is discarded.

Under **Agent connections**, add an agent and optionally enable a notification webhook. Expand **MCP access** to review each token’s permissions, issue a token or revoke one. Choose **Service limits** on the agent to set the question reply time, context size and event wait. Reply times start at five seconds. The default option shows the fallback duration. The one-time token dialog shows the Streamable HTTP endpoint and authentication method. Existing unassigned tokens remain available for revocation.

On an existing Asterisk server, **Sync extensions** under **Extensions** refreshes the list of
destinations. Use **Apply configuration** to activate the updated routes. See
[Connect existing Asterisk](asterisk.md#connect-existing-asterisk) for the one-time includes.

The dashboard starts with accounts from the existing installation. It imports their settings
when you first edit equipment. Review the extensions and their permissions before installing.
An import includes configured accounts only. Add any extensions from a custom dialplan separately.
An unrestricted extension allowlist becomes individual permissions on imported extensions.

Gateways, SIP providers, extensions, assistant connections and outgoing policies are versioned
in `data/phone-system.sqlite`. It contains private account credentials. Keep the file owner-only
(mode 600) and out of exports. Repair or remove unfinished accounts before installation.
Save a gateway or select **Device setup** next to it to see the registration and forwarding values.
During phone-initiated call access setup, leave Android’s pairing window open
and enter its six digits in **Android app → Finish call access** on your trusted
local dashboard. You can also reply to the notification directly on the phone.

For Voice Calls MCP Gateway, apply the phone profile, then open **Android app** beside
the gateway and generate a pairing code. You can also enter details by hand in Voice SIP
Agent on Android or in **FXO Port** on a landline adapter.
An ATA address helps you find its settings page. Use the SIP server address that reaches Asterisk
from the device’s network. If the host is configured for loopback only, enter a reachable address.
A password, destination, address or transport change invalidates setup confirmation.
Overview reports registration separately.

**Allow incoming calls** controls whether the gateway accepts calls from its connected line.
It can ring an extension, answer unknown callers using the assistant, send them to enabled voicemail
or return busy. **Allow outgoing calls** controls whether the same gateway can carry calls out.
The system must also permit external calling. Use **Associated phone number** for the number a person
can call back. **Select agent** chooses the notification recipient for the line. Calls without a line or
profile assignment use the shared recipient if one is selected.

Gateways inherit the system currency and dialling prefixes until you override them. **Lowest available price**
compares only prices in the same currency. When available prices use different currencies, it uses an eligible
preferred gateway or asks you to choose one. **Any free gateway** uses a permitted online gateway with
capacity and tries the preferred gateway first when available. Extensions dialling externally through the PBX
directly use the preferred gateway.

Changing a provider’s address, adapter or port clears the passwords of its linked extensions in the draft.
A new agent notification URL needs its own credentials. Leave the URL field empty when retaining
the saved address. When adding an extension, leave its number empty to assign the next unused number.

A saved draft can be simulated. The bridge and renderer use only the version selected by
`PHONE_SYSTEM_REVISION` in the host environment. Leave this value to the installer.
Incoming rules, the transfer destination and voicemail mode edited while a phone draft is pending
travel with it. Discarding that draft also discards those related changes.

## Apply from the dashboard

Asterisk needs a working control account with module reload permission, an audio connection and a private folder shared with the bridge. Managed installations set up the includes automatically. For existing servers, use the [include installer](asterisk.md#connect-existing-asterisk) once. The default is `DATA_DIR/asterisk`. The bridge host can override it with `PBX_CONFIG_DIR`. Use a dedicated folder writable by the bridge and readable by Asterisk under the same account. The Compose service mounts the templates read-only.

The **Voicemail extension** changes the PBX dial plan. The bell next to **Settings** opens
the saved changes, including an extension added or removed under **Voicemail**.

Open **Settings → Phone server/PBX**. Save your edits, review the changes below the form and choose **Apply configuration**. The bridge checks for calls, reloads the managed endpoints and dialplan, verifies the revision and reconnects. If the reload fails it restores the prior files and keeps the draft. Correct the connection or account settings and choose **Retry**. The app never runs shell commands supplied by a browser.

## Host-managed installations

For installations without a shared folder, the existing host installer remains available. Use one installation method consistently.

The dashboard also edits settings shared with the host or the phone system. These include
network addresses, passwords, updates, the external calling permission and screening. Saving them does not restart services or deploy phone system configuration.

Pending non-secret changes are stored in SQLite. Replacement credentials and private URLs
are staged separately in the owner-only `data/dashboard-pending.sqlite` until applied. Never
share this file. Old drafts remain readable. The dashboard never returns saved secrets.
Before activation, expand **Review changes**. Use **Undo** for a single setting or **Discard server changes**
to remove the installation draft, including replacement credentials. Independent preferences stay.

1. Wait for calls to finish. On the bridge host, use Node 24 and the account owning `.env`
   and `data/`. In the project root, run `node scripts/apply-dashboard.ts`.
   It pauses new bridge calls and checks the running service for active calls and channels.
   For first setup without a phone server, stop the bridge before applying.
   It checks for conflicting edits, updates `.env` atomically and removes the applied draft.
   If a value differs, check local edits and Compose overrides before retrying.
2. For phone system changes, [render, install and reload Asterisk](asterisk.md).
   Use the same revision for the bridge and generated files. For a separate PBX, render on the
   installation host using the Linux PBX’s private address and matching media and ARI credentials.
   Transfer the rendered configuration privately. Keep the account database on the bridge host.
3. Recreate the service with `docker compose up -d --force-recreate bridge`.
   On macOS and Windows, include [both desktop overlays](dashboard.md).
   Check registrations and connectivity. A managed dialplan publishes its phone revision.
   The bridge checks it on connection and every 15 seconds. If the revision differs or cannot
   be read, new bridge calls pause. Re-render and reload the matching files, then confirm the
   dashboard shows a connection. Failed host installs keep the draft for correction and retry.
   Revoked client access remains revoked. If a port is published by Compose,
   update the published port on the host and keep the container port fixed.

A mixed edit must work both before and after host activation. If an edit relies on a
pending host value, activate the host change first.
