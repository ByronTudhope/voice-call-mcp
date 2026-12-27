; This authenticated listener is reachable only on the private container network.
[media_bridge]
type=websocket_client
connection_type=per_call_config
uri=ws://bridge:9099/media
protocols=media
username=asterisk
password=${MEDIA_WS_PASSWORD}
connection_timeout=2000
reconnect_interval=500
reconnect_attempts=3
tls_enabled=no
