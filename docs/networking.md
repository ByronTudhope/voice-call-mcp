# Networking

The [native installation](installation.md) puts the application and managed Asterisk on a private container network. The dashboard and MCP listen on the host’s loopback address. A separate loopback port is reserved for tunnelling audio from an existing PBX.

The [desktop Compose deployment](desktop.md) tunnels ARI and media through SSH.

On a single Linux host the containers use host networking, so there is no Docker NAT between devices and Asterisk. Each service binds to a
specific address rather than `0.0.0.0`.

## Managed desktop networking

A desktop VM can report a published UDP port even when its host forwarder only
handles TCP. On a Mac with Colima's SSH forwarder we verified this using a
loopback UDP probe. Changing the shared VM is unnecessary. The manager binds
SIP and RTP on the selected private host address and carries datagrams over one
attached engine stream. In the application container a connected UDP socket per
phone flow relays to the PBX on the installation network. The manager owns the
reply addresses. Asterisk advertises the address reachable by the phone and
uses symmetric RTP. Keep the manager running while the PBX is in use.

Managed Asterisk gives local phones and gateways a 60-second registration.
After a restart, their next registration replaces the old relay address.
**Reachable** means the phone server can reach the device. If an extension
can dial out but stays **Unreachable**, reconnect that SIP account in the
phone app to refresh its address.

Allow incoming SIP on 5060 and 5070 (TCP and UDP) and audio on UDP 10000–10099
on the device network if the host firewall asks. Asterisk control on 8088 and
managed audio on 9100 stay inside the installation network. The audio WebSocket
checks the installation certificate. If the computer moves to a different network,
select its new device address in **Settings → Phone server/PBX** and apply the change.

For a disposable test with two synthetic phones outside the VM, run these
commands with Go, Node 24 and Docker. Reserve loopback UDP 5060 and 10000–10009.
The test network is internal and no real account or line is used.

```sh
docker build -t voice-call-mcp:distribution ./bridge
node bridge/test/desktop-media.ts
```

Both phones must register, take turns calling one another and receive the other
phone's tone. The final check requires zero active channels. This checks the
host-to-VM boundary. It does not test a physical phone, a remote provider or a
router. Windows and native Linux device testing remain outstanding.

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
| 8791 TCP | Private phone LAN address | Android pairing, health and configuration over pinned HTTPS | LAN only |
| 8091 TCP | `127.0.0.1` | mock-grok | Never |

`modules.conf` disables channel drivers that would otherwise listen on all interfaces (IAX2, DUNDi, UNISTIM).

Each endpoint sets `media_address` and `bind_rtp_to_media_address=yes`, so its RTP uses the same address as its SIP
transport.

## NAT and remote phones

- **LAN devices and gateways** need nothing beyond the LAN.
- **Siperb** uses outbound TLS registration from Asterisk. With media relaying enabled on
  the Siperb connection, calls in either direction use the established connection and relay.
  No inbound port forwarding or public address is required on the phone server for this setup.
  Confirm the relay setting with the provider before using a remote phone.
- **Other remote softphones**: put them on a VPN (Tailscale, WireGuard) and add a transport and endpoint bound to the
  VPN address, following the patterns in `pjsip.conf.tmpl`. Don't expose 5060 to the internet.

## Reaching the MCP server

The agent needs HTTPS access to `/mcp`. Options, from simplest:

1. **Tailscale Serve** (tailnet only):
   `sudo tailscale serve --bg --https=8443 http://127.0.0.1:8790`.
2. A reverse proxy on a VPN-only interface with TLS.

Don't publish the MCP endpoint on the open internet. The bearer token is the only authentication.

## Firewall checklist

- No router port forwards for 5060, 5070, 8088, 8790, 8791 or 9099.
- Allow TCP 8791 from trusted phones for the Android gateway. Keep the dashboard on loopback.
- If you use a host firewall, allow 5060 and 5070 (UDP/TCP) and 10000-10099/UDP from the LAN.
- If you run fail2ban, exempt your LAN and VPN ranges so your own devices are never banned.
