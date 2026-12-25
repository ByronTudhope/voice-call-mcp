# Security policy

## Reporting a vulnerability

Please report security issues privately, not in public issues: open the [Security tab](https://github.com/ByronTudhope/voice-call-mcp/security) and choose
**Report a vulnerability** (GitHub private vulnerability reporting). This creates a private security advisory that
only you and the maintainer can see.

Include what you found, how to reproduce it, and the impact. Don't include real phone numbers, transcripts or keys.
You should get a reply within a week.

## Scope

In scope: the bridge (`bridge/`), the scripts, and the Asterisk templates as shipped, for example authentication
bypass on MCP or the media websocket, ways to place calls without `confirm`, bypassing `DENIED_PREFIXES`, or leaking
secrets or caller numbers into logs.

Out of scope: Asterisk itself, xAI's API, third-party apps and devices, and deployments that expose ARI, MCP or SIP
to the internet against the [security guide](docs/security.md).

## Supported versions

Only the latest release gets fixes while the project is pre-1.0.
