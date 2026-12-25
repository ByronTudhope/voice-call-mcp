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
