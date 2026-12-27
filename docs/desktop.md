# Docker Desktop with a Linux PBX

For the native app and its optional managed phone server, use [Install Voice Call MCP](installation.md). This guide covers the separate Compose deployment.

Run the bridge and mock voice service on macOS or Windows. Asterisk stays on a private Linux host or VM.
The [single-host Linux setup](setup.md) is unchanged. Use a disposable PBX without gateways for the checks below.

Only the desktop initiates SSH (TCP 22 over your LAN or VPN). The bridge, mock and SSH client share a Docker
network namespace. The desktop publishes MCP on `127.0.0.1:8790`, with the usual bearer token.
The optional [dashboard overlay](dashboard.md) publishes a second loopback port for the administrator.

| Connection | Route |
|---|---|
| Bridge → Asterisk | SSH local forward from container loopback 8088 to Linux loopback 8088, with ARI credentials |
| Asterisk → bridge | SSH reverse forward from Linux loopback 9099 to container loopback 9099, with media authentication |
| Bridge → mock | `ws://127.0.0.1:8091/v1/realtime` inside Docker |
| Test phone → Asterisk | SIP and RTP directly to the Linux LAN address, as in [networking](networking.md) |

The [setup wizard](setup.md#guided-setup) can collect the desktop settings and run an isolated
test call. Complete the SSH key and Linux Asterisk steps below before connecting your own PBX.

## Prepare both machines

1. **Linux** — Follow [setup steps 1–4](setup.md) on the PBX, using its private IP for `HOST_LAN_IP`.
   Leave ARI and the media URI on loopback. Skip starting the Linux bridge. Linux port 9099 must be free.
2. **macOS** — Start Docker Desktop. Use Terminal and clone under your home directory on a local volume
   shared with Docker. Install the Xcode Command Line Tools if Git is missing.
3. **Windows** — Enable Docker Desktop's WSL 2 integration for Ubuntu and switch to Linux containers.
   Run all desktop commands in Ubuntu as a regular user. Install `git openssh-client openssl perl curl`
   with apt. Clone inside `~` in WSL, outside `/mnt/c`, so scripts have LF endings and Unix permissions work.

On the desktop use Docker Compose 2.24.4 or newer. No Docker host networking is needed.
Use the same revision as the PBX. From a fresh clone run:

```bash
docker compose version
git clone https://github.com/ByronTudhope/voice-call-mcp.git
cd voice-call-mcp
./scripts/init-env.sh
mkdir -m 700 .pbx-ssh
ssh-keygen -t ed25519 -N '' -f .pbx-ssh/id_ed25519
```

In the desktop `.env`, set `PBX_SSH_HOST` to the PBX IPv4 address reachable from Docker and
`PBX_SSH_USER` to its forwarding account. Copy only `ARI_USER`, `ARI_PASSWORD` and
`MEDIA_WS_PASSWORD` from the Linux settings via a password manager. Keep the desktop's generated IDs and
MCP token. Leave `GROK_MODE=mock`, gateways and real dialling off, and keys and webhooks empty.
The overlay fixes ARI, media and mock addresses as above and uses `MCP_LISTEN_PORT` for the desktop port.

## Authorise the tunnel

Use a dedicated unprivileged, key-only SSH account on Linux. Keep sshd's `GatewayPorts no` so remote
forwards stay private. Allow TCP forwarding in both directions for this account and disable Unix socket
forwarding (`AllowStreamLocalForwarding no`). In its `~/.ssh/authorized_keys`, prepend the following
options and a space to the desktop **public** key from `.pbx-ssh/id_ed25519.pub` on one line:

```text
restrict,port-forwarding,permitopen="127.0.0.1:8088",permitlisten="127.0.0.1:9099",command="/bin/false"
```

From the trusted Linux console, read `/etc/ssh/ssh_host_ed25519_key.pub`. On the desktop create
`.pbx-ssh/known_hosts` with one line containing the exact PBX IP, a space and that public key
(`ssh-ed25519 …`). Keep the unencrypted client key private. Only the tunnel mounts this directory, read-only.

## Start and verify

Run from the desktop repository root in Bash or zsh. Use this function for every Compose command.
If either permissions check fails, fix it before starting the services.

```bash
desktop() { docker compose -f docker-compose.yml -f compose.desktop.yml --profile mock "$@"; }
chmod 600 .env .pbx-ssh/id_ed25519
desktop config --quiet
desktop build bridge tunnel
desktop run --rm --no-deps bridge sh -ec 'test -r /prompts/trusted-callers.json && test -r /data/prompts/base.md && test -w /data'
test -r .pbx-ssh/id_ed25519 && test -s .pbx-ssh/known_hosts
desktop up -d
desktop ps
curl -fsS http://127.0.0.1:8790/healthz
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8790/mcp
```

- Wait for `"ari":true` and expect HTTP 401 without a token. Confirm `desktop ps` publishes only loopback MCP.
  On Linux, `ss -lnt` should show 8088 and 9099 only on loopback.
- Register a [test softphone](devices.md#softphones) as 1001 with the **Linux** SIP credentials.
  Call 600 for echo, then 1002. Wait for the mock greeting tone, send a 400 Hz tone for one second and
  listen for its echo. Hang up and check `./scripts/ast.sh "core show channels count"` on Linux for zero active channels.
- Check that `list_calls` returns the synthetic call. Run `desktop down` then `desktop up -d`.
  Verify the record and local prompts persist and repeat the call. Use the same restart after changing settings.
  Keep Docker and the desktop awake while accepting calls.

## Troubleshooting

- **Mount or permission errors** — Check Docker file sharing or WSL integration, the clone location,
  and that `BRIDGE_UID` and `BRIDGE_GID` match `id -u` and `id -g`. Rebuild after an ID change.
- **ARI stays false** — Check `desktop logs --tail 20 tunnel`, private routing, SSH permissions, Linux ARI
  and the matching credentials. Verify changed host keys at the Linux console. The tunnel retries automatically.
  With no calls active, `desktop stop tunnel` should drop ARI and `desktop start tunnel` should restore it.
- **Port already in use** — If desktop 8790 is occupied, change `MCP_LISTEN_PORT` and the client URL.
  If reverse forwarding fails, check Linux 9099 for a second bridge or tunnel. SSH exits on forwarding failure.
- **No mock audio** — Check `desktop ps` for mock-grok and the Linux media password and URI.
  A healthy ARI connection alone does not verify the reverse media path.
