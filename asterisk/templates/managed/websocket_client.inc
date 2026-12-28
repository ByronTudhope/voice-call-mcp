; This authenticated listener is reachable only on the private container network.
[media_bridge]
type=websocket_client
connection_type=per_call_config
uri=wss://bridge:9100/media
protocols=media
username=asterisk
password=${MEDIA_WS_PASSWORD}
connection_timeout=2000
reconnect_interval=500
reconnect_attempts=3
tls_enabled=yes
ca_list_file=/managed/bridge.crt
verify_server_cert=yes
verify_server_hostname=yes
