# Security

Voice Call MCP can make phone calls that cost money and can speak on your behalf. Treat its endpoints as sensitive.

## Checklist

- [ ] `.env` is chmod 600 and never committed. `asterisk/etc/` (rendered, contains passwords) is git-ignored.
- [ ] ARI (8088), media (9099) and MCP (8790) are restricted to host loopback. On [Docker Desktop](desktop.md)
  only MCP is published, on `127.0.0.1`. Keep the SSH key private and verify the PBX host key.
- [ ] MCP is reachable only over a private network (Tailscale Serve or a VPN), never Tailscale Funnel or a public proxy.
- [ ] No router port forwards for SIP (5060, 5070). Forward the RTP range only if you need audio for remote Siperb calls.
- [ ] Keep `ENABLE_REAL_WORLD_DIALLING` and individual outgoing gateways off until needed.
- [ ] Protect `data/phone-system.sqlite` and `data/dashboard-pending.sqlite` like `.env`.
  Verify each assistant’s destination before sharing call events or transcripts.
- [ ] `DENIED_PREFIXES` covers premium-rate ranges for your country.
- [ ] `MAX_CALL_SECONDS` and `MAX_CONCURRENT_CALLS` are set to limits you're comfortable paying for.
- [ ] Review [caller access](configuration.md#trusted-callers) in Contacts. Grant Owner only to personal numbers.
- [ ] Set credentials per webhook connection. The receiver verifies the HMAC signature or, for a
  [Grok Bot routine](setup.md#7-connect-grok-bot-or-another-mcp-client), the bearer token.
- [ ] fail2ban or similar, if used, exempts your LAN and VPN ranges.

## Secrets

`init-env.sh` generates `ARI_PASSWORD`, `MEDIA_WS_PASSWORD`, `MCP_TOKEN` and SIP passwords with
`openssl rand -hex 24` and never prints them. `set-xai-key.sh` and `set-webhook-secret.sh` read values with hidden
input. Rotate a dashboard password in Dashboard access. To replace an MCP token, issue a new
client token in Agent connections and revoke the previous client. To rotate generated PBX
credentials, clear the target value in `.env`, run `./scripts/init-env.sh`, re-render, reload Asterisk
and restart the bridge, then update the device that uses it.

Treat logs as sensitive. Caller numbers are masked in routine call logs, but provider errors and PBX diagnostics
may include identifying details. Review and redact logs before sharing them.

## Guard rails in the bridge

- `make_call` needs `confirm=true`. Your agent should only set it after you approve that specific call.
- Local extensions are limited to `ALLOWED_EXTENSIONS`.
- Real-world numbers must be full `+E.164` (8 to 15 digits); malformed numbers and `DENIED_PREFIXES` are refused.
- [Gateway country rules](configuration.md#mcp-gateway-policy) apply only to outgoing MCP calls after global denials.
- Caller ID can be spoofed. Treat trusted caller matches as routing hints. Verify sensitive requests separately.
- Only explicit outbound owner calls receive the standing profile. Global instructions, inbound defaults,
  trusted caller notes and per-call context can still reach the model. Keep secrets out of those fields.

## Data

Call records, transcripts and operator Q&A are stored unencrypted in `data/`. They contain real conversations and
phone numbers. Restrict access to this directory and decide how long to keep it. There is no automatic expiry.
An MCP client with the bridge token can read other calls. A call ID selects a conversation and does not limit
the client's permissions.

Live mode sends audio and session instructions to xAI. The start webhook includes call instructions
and the context pack. Opting in to `call_ended` can send operator messages, handoff notes and DTMF
digits in the transcript. Avoid collecting PINs or other credentials. Use the receiver's final URL
over HTTPS or loopback. Redirects fail and delivery is best effort.

## Consent and local rules

You are responsible for following the law where you and the people you call are:

- Some places require telling people they're speaking to an AI, or that a call is recorded or transcribed. Set
  `DISCLOSURE_GREETING=on` to speak `DISCLOSURE_TEXT` / `INBOUND_DISCLOSURE_TEXT` at the start of each call.
- Automated or unsolicited calls are restricted in many countries.
- With [live listen](handoff.md#live-listen), anyone who answers the handoff phone can hear and take over calls. Use a private extension without forwarding or automatic answering.
- Transcripts are recordings of a kind. Tell callers where that's required.

## Reporting a vulnerability

See [SECURITY.md](../SECURITY.md).
