# Voice Call MCP 0.2.0-beta.2

Fresh installations on Windows, macOS and Linux now select **Beta** automatically when you use the beta installer. If you kept data from an earlier installation, setup keeps your saved channel. Check that it’s set to **Beta** if you want beta updates.

## Installation and updates

- **Windows** checks hardware virtualisation before Podman setup and offers a manual MSI download if WinGet is missing or fails.
- **macOS** checks virtualisation before starting or installing Colima. Look for `macos` in the download name. Existing installations still recognise updates.
- **Rootless Podman** can now set up managed Asterisk without a default registry. The manager resumes containers after a reboot unless you stopped the installation. It also restarts managed Asterisk when a bridge update changes its network address.
- **Windows and macOS** explain when Start at login takes effect. Quitting the tray or menu bar app leaves the manager running.

Follow the [installation guide](installation.md) for platform requirements, including nested virtualisation in a VM. Check the [GitHub release](https://github.com/ByronTudhope/voice-call-mcp/releases) for installer signing warnings and [verify your download](distribution.md#verify-downloaded-files) before opening it.

[Full changelog](../CHANGELOG.md) · [Code signing policy](code-signing.md)

---

# Voice Call MCP 0.2.0-beta.1

This beta brings setup, call history and voicemail together in a local dashboard. A desktop manager handles the services that keep your phone line running.

## What to try

- Start with a softphone and test audio on your own network. Use a managed Asterisk server or connect one you already run.
- See which phones are connected, check gateway health and review pending phone changes.
- Let trusted callers through, make a temporary exception for a call you expect and send unknown callers to voicemail.
- Catch up in the voicemail inbox, filter call history and listen in before taking over a live conversation.
- Choose an update channel and schedule updates for quiet hours.

## Before installing

Check [GitHub Releases](https://github.com/ByronTudhope/voice-call-mcp/releases) for the matching tag and installer warnings. This beta is planned with unsigned Windows installers and macOS installers without Developer ID signing or notarization. SmartScreen may warn about the publisher and Gatekeeper may block installation. Linux packages and repository metadata require signatures. The signed manifest covers downloads on every platform.

[Verify your download](distribution.md#verify-downloaded-files) using a trusted release key. Choose **Beta** during [installation](installation.md). If you’re moving from a source checkout, stop the old service before importing your data. Set a new dashboard password and issue new MCP tokens after import.

[Full changelog](../CHANGELOG.md) · [Code signing policy](code-signing.md)

---

# Voice Call MCP 0.1.0-beta

[GitHub prerelease](https://github.com/ByronTudhope/voice-call-mcp/releases/tag/v0.1.0-beta) · 25 December 2026

This first beta connects an MCP client to a phone line through a self-hosted bridge,
Asterisk and Grok Voice. Start with a softphone and the local mock service, then
add an xAI API key when you're ready for live calls.

## What you can try

- Place and answer calls, respond to the voice agent’s questions and use `say` to speak exact text during a call.
- Transfer a call to the owner with a private briefing, a direct transfer or monitored handoff.
- Route unknown landline callers to a fallback phone. A caller who hangs up while it rings now counts as a missed call.
- Connect over HTTP or stdio using the [client templates](../resources/README.md).
  Optional webhooks can wake an operator such as Grok Bot.

## Before your first call

Follow the [setup guide](setup.md) on Linux with Docker Compose v2. Install
[Asterisk](asterisk.md) separately on the same host using version 22.8 or later in
the 22 series with `chan_websocket`. The bridge uses host networking.

Review trusted callers and private prompts before going live. Real-world dialling,
automatic AI disclosure and the `call_ended` webhook are off by default.
The bridge saves transcripts locally. Enabling `call_ended` also sends the
transcript to your configured webhook. Review [security](security.md) and
the [project notices](../README.md) before handling real calls.

## Upgrading an existing installation

Run `./scripts/init-env.sh` as the non-root project owner. For landline screening,
re-render and install both `[screened-ring]` and `[screened-cancel]` in
`extensions.conf` and load `app_originate.so`. See the [changelog](../CHANGELOG.md)
for other upgrade steps.
