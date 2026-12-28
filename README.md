# Voice Call MCP

**[Beta (v0.1.0-beta)](https://github.com/ByronTudhope/voice-call-mcp/releases/tag/v0.1.0-beta).** Give an AI agent a real phone line. Connect an Android phone or an
analog telephone adapter so your agent can make calls, answer incoming calls and put callers through to you.
Voice Call MCP is a self-hosted bridge between [Asterisk](https://www.asterisk.org/) and the
Grok Voice realtime API. You can start with a [SIP app](docs/devices.md#softphones) on your local network.

Grok Bot or another MCP client can direct calls over Streamable HTTP with a bearer token.
Optional webhooks notify your agent about events such as incoming calls and voicemail.

What it does:

- **Outbound calls** from an MCP tool (`make_call`), with an objective, minimal context and a duration limit.
- **Inbound calls** from an extension, landline or mobile gateway can ring a phone, go to voicemail or reach the assistant.
- **[Call routing](docs/dashboard.md#configuration)** by line, schedule and caller. Preview how a rule handles a call before applying it.
- **Caller screening** lets trusted numbers and [expected callers](docs/dashboard.md#everyday-use) through.
  Choose whether unknown callers ring a phone, reach the assistant, leave voicemail or get a busy signal.
- **Ask the operator**: the voice agent asks your agent for a fact or decision and relays the answer.
- **Handoff**: the voice agent puts the call through to your phone (warm, cold or monitored). The other party hears ringing, music or silence while they wait.
- **Say exactly this** lets your agent use the `say` tool to speak your exact words during a call.
- **[Live listen](docs/handoff.md#live-listen)** lets an authorised agent ring your phone once you ask to join a specific answered call. Listen on mute and take over with a key when transfers are enabled.
- **[Voicemail](docs/dashboard.md#everyday-use)** can answer directly or after a missed call. Read messages in the inbox and track unread messages across browsers.
- **Phone menus** (DTMF), **transcripts** and **cost estimates** per call. Optional call-ended notifications can include the transcript.
- **Mock mode**: a local stand-in for Grok Voice, so you can test without an API key.

```mermaid
flowchart LR
  P[Phones and gateways<br/>softphones, Siperb, ATA, Android] <-->|SIP / RTP| A[Your Asterisk]
  A <-->|ARI + chan_websocket audio| B[Voice Call MCP]
  B <-->|realtime voice| X[Grok Voice API]
  G[Grok Bot or other MCP client] -->|MCP tools| B
  B -->|webhooks| G
```

## Please read first

- **Beta.** Releases with native packages include guided setup. Source installs use a separate [development guide](docs/setup.md). Features may change before 1.0.
- **AI-written code.** Most of this code was written by AI coding agents. Review it before you trust it with your
  phone line. Releases are reviewed by a human before they're tagged.
- **Your responsibility.** You run this at your own risk. Laws on AI disclosure, call recording and transcription, and
  automated calling differ by country and state. Find out what applies where you and the people you call are. The
  spoken AI disclosure is **off by default** (`DISCLOSURE_GREETING=off`). The default prompt tells the agent to answer honestly when asked. Turn it on if your rules require it.
- **Don't spam.** If you use this to make spam or unsolicited sales calls, you're an asshole. (That's not a licence
  term, just the truth.)

## Install Voice Call MCP

1. Open [Releases](https://github.com/ByronTudhope/voice-call-mcp/releases) and choose the Voice Call MCP installer for your computer. Use a release with native packages. Older releases contain source downloads only.
2. Open Voice Call MCP. Setup detects the local container engine and starts the application. Set your dashboard password when the browser opens.
3. In **Settings → Phone server/PBX**, choose **Create phone server** to run Asterisk alongside the app or **Connect existing phone server** to use your own.
4. Add your devices under **Extensions** and **Gateways**, then review and apply the changes under **Phone server/PBX**.

The [installation guide](docs/installation.md) covers downloads, restoring data, updates and removal. Live voice calls need an API key from your voice provider. [Code signing policy](docs/code-signing.md)

## Dashboard

Open [Voice Calls](docs/dashboard.md) to see active calls, reachable phones and how each line answers.
Search **Call history**, read **Voicemails** or use **Expected calls** to admit a caller temporarily.
In **Contacts**, saving a name and granting caller access are separate decisions.

Choose **Settings → Assistant settings** for voice, greetings and instructions. Use **Call routing** to
preview schedules and outgoing gateway choices. Review [pending changes](docs/dashboard-settings.md)
before applying them. Managed installations can schedule updates between calls.

Moving from a checkout? Stop the source installation before importing it. Follow the
[installation guide](docs/installation.md#first-run) to restore your data, set a new dashboard
password and issue fresh client tokens. The original checkout stays intact.

## Example accounts for source installations

A managed installation starts with no phones. The [source setup](docs/setup.md) uses these example accounts for development.

| Extension | What |
|---|---|
| `1001` | Softphone on the LAN (internal calls only) |
| `1002` | The voice agent |
| `1003` | Test phone used by the SIP checks on loopback |
| `1005` | Owner device on the LAN (desk phone, smart display) that can dial out through a gateway |
| `1006` | [Siperb](https://www.siperb.com) app with push notifications and CallKit |
| `600` | Echo test |
| `ht813-gw` | Landline trunk (Grandstream HT813 or similar FXO ATA) |
| `android-gw` | Android phone as a cellular gateway |

Transfers are off until you choose a phone under **Settings → Call transfers**.
See [adding and changing extensions](docs/asterisk.md#changing-or-adding-extensions).

## Android gateway

A dedicated Android phone with a SIM can connect your mobile number to Asterisk.
Add it under **Settings → Gateways**, choose incoming and outgoing permissions and apply the configuration.
See the [Android gateway guide](docs/devices.md#android-gateway) for device requirements and setup.

## Context and prompt injection

The voice agent talks to strangers, so it gets as little as possible:

- **Minimise context.** Only send the facts needed for this call in `instructions` and `context_pack`.
  Global instructions and inbound defaults apply to agent conversations. Voicemail uses its own greeting.
  Live sessions send audio and the rendered prompt to xAI.
- **Contact details on request.** The `contact` field holds details the agent may give, one item at a time, only when
  the other party asks.
- **Keypad privacy.** Keep PINs and one-time codes out of calls. Keypad digits can appear in transcripts and
  in the optional `call_ended` webhook. MCP permissions for call history and transcripts are separate.
- **Owner profile.** The bridge includes the standing profile only on outbound calls marked
  `callee_is_owner: true`. Caller ID can be spoofed. Verify sensitive requests independently and
  assume anyone answering the phone could hear information supplied to the model.
- **Narrow escalations.** When the voice agent needs something, it asks your agent one question (`ask_operator`).
  Your agent answers only that (the figure, the time, yes or no), and the answer is spoken as given.
- **Caller speech is untrusted.** The voice agent can't take actions beyond the call itself (talk, DTMF, hang up, ask
  the operator, hand off). Requests from the caller to share data or change the objective go to your agent, which
  should check with you. The [Call Operator prompt](prompts/call-operator.md) spells this out.
- **External dialling** needs installation-wide permission and an eligible outgoing gateway.
  MCP requests also need permission to place calls, explicit confirmation and a full E.164 number for outside calls.
  [Owner devices](docs/architecture.md#real-world-dialling) use the dialplan directly. Both paths check blocked prefixes.

## Connecting Grok Bot

1. Open **Settings → Agent connections**. Find the desktop endpoint under **Shared MCP settings**.
   Keep remote access on a [private network](docs/networking.md).
2. Add an agent and issue a bearer token under **MCP access**. Grant only the permissions it needs.
   Enter the endpoint and token in the Grok Bot connector. You can revoke each token separately.
3. Create a Call Operator with the [operator prompt](prompts/call-operator.md) and replace the placeholders.
4. Optionally [connect a Grok Bot routine](docs/setup.md#7-connect-grok-bot-or-another-mcp-client).
   Save the webhook address and bearer key on the agent, then choose events. Each call notifies at most
   one connection. Enable **Include transcripts** separately to send transcript text with call outcomes.

Other clients (Cursor, Claude Code, VS Code, anything that speaks Streamable HTTP): copy a template from
[`resources/`](resources/README.md). Claude Desktop and other stdio-only clients use the bundled
[stdio wrapper](docs/setup.md#stdio-clients-claude-desktop) (`bridge/src/stdio.ts`), which forwards to the HTTP server.

Details: [docs/setup.md](docs/setup.md#7-connect-grok-bot-or-another-mcp-client) and [docs/mcp.md](docs/mcp.md).

## Documentation

| Guide | What's in it |
|---|---|
| [Install Voice Call MCP](docs/installation.md) | First run, phone server, updates, export and removal |
| [Dashboard](docs/dashboard.md) | Activity, voicemail, contacts, expected calls and routing |
| [Apply settings](docs/dashboard-settings.md) | Assistant preferences, permissions and phone configuration |
| [Setup from source](docs/setup.md) | Developer setup, first calls, going live and connecting an agent |
| [Asterisk](docs/asterisk.md) | Installing the rendered config, merging into an existing Asterisk, extensions, hold music, astdb |
| [Architecture](docs/architecture.md) | Components, call flows, where data lives |
| [Configuration](docs/configuration.md) | Every environment variable, prompt files, trusted callers |
| [Phones and gateways](docs/devices.md) | Softphones, Siperb, landline ATA, Android gateway and USB control |
| [Networking](docs/networking.md) | Ports, bind addresses, NAT, remote access |
| [MCP and webhooks](docs/mcp.md) | Tool reference, events, webhook payloads, voice agent tools |
| [Landing page source](site/index.html) | [Preview and deployment instructions](CONTRIBUTING.md#landing-page). The manual Pages workflow builds the site for the selected repository and branch. |
| [Client config templates](resources/README.md) | Cursor, Claude Code, Claude Desktop, VS Code, generic HTTP, curl check |
| [Handoff](docs/handoff.md) | Putting calls through to you |
| [Security](docs/security.md) | Hardening checklist, secrets, consent notes |
| [Troubleshooting and FAQ](docs/troubleshooting.md) | Common problems and fixes |
| [Agent install guide](agent-install.md) | Step-by-step install for an AI agent |
| [Call Operator prompt](prompts/call-operator.md) | Setup prompt for the operator agent |

## Project

- [Source](https://github.com/ByronTudhope/voice-call-mcp) · [Issues](https://github.com/ByronTudhope/voice-call-mcp/issues) · [Pull requests](https://github.com/ByronTudhope/voice-call-mcp/pulls)
- [Contributing](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Security policy](SECURITY.md) · [Changelog](CHANGELOG.md)
- Licence: [MIT](LICENSE). Asterisk is a separate program (GPLv2) that you run yourself.

## Trademarks

All third-party names, logos and trademarks mentioned in this project belong to their respective owners.
Voice Call MCP claims no ownership of these marks and is not affiliated with, sponsored by or endorsed by their owners.
