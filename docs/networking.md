# Networking

The [desktop setup](desktop.md) tunnels ARI and media through SSH and publishes only MCP on desktop loopback.

On a single Linux host the containers use host networking, so there is no Docker NAT between devices and Asterisk. Each service binds to a
specific address rather than `0.0.0.0`.

## Ports

| Port | Bound to | Used by | Expose? |
|---|---|---|---|
| 5060 UDP | `127.0.0.1` | Test phone 1003 | No |
| 5060 UDP/TCP | `HOST_LAN_IP` | Softphones and devices (1001, 1005) | LAN only |
| 5070 UDP/TCP | `HOST_LAN_IP` | Gateway trunks (ATA, Android) | LAN only |
| 5061 TCP (TLS, client) | `HOST_LAN_IP` | Outbound registration to Siperb | Outbound only, no forward needed |
| 10000-10099 UDP | per endpoint `media_address` | RTP audio | LAN; see Siperb below |
| 8088 TCP | `127.0.0.1` | Asterisk ARI / HTTP | Never |
| 9099 TCP | `127.0.0.1` | Bridge media websocket | Never |
| 8790 TCP | `127.0.0.1` | Bridge MCP | Only through a private network (e.g. `tailscale serve`) |
| 8091 TCP | `127.0.0.1` | mock-grok | Never |

`modules.conf` disables channel drivers that would otherwise listen on all interfaces (IAX2, DUNDi, UNISTIM).

Each endpoint sets `media_address` and `bind_rtp_to_media_address=yes`, so its RTP uses the same address as its SIP
transport.

## NAT and remote phones

- **LAN devices and gateways** need nothing beyond the LAN.
- **Siperb**: signalling is an outbound TLS registration, so no inbound port is needed for it. Media goes directly
  between the phone and Asterisk using ICE. Asterisk learns its public address with STUN (`stunaddr` in
  `rtp.conf`), so a dynamic public IP works. When the phone is on another network, forward UDP 10000-10099 on your
  router to the host so audio can reach it.
- **Other remote softphones**: put them on a VPN (Tailscale, WireGuard) and add a transport and endpoint bound to the
  VPN address, following the patterns in `pjsip.conf.tmpl`. Don't expose 5060 to the internet.

## Reaching the MCP server

The agent needs HTTPS access to `/mcp`. Options, from simplest:

1. **Tailscale Serve** (tailnet only):
   `sudo tailscale serve --bg --https=8443 http://127.0.0.1:8790`.
2. A reverse proxy on a VPN-only interface with TLS.

Don't publish the MCP endpoint on the open internet. The bearer token is the only authentication.

## Firewall checklist

- No router port forwards for 5060, 5070, 8088, 8790 or 9099.
- If you use a host firewall, allow 5060 and 5070 (UDP/TCP) and 10000-10099/UDP from the LAN.
- If you run fail2ban, exempt your LAN and VPN ranges so your own devices are never banned.
