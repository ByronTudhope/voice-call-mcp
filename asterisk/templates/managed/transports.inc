; SIP transport sockets are inside the container. The host publishes or
; forwards only the configured device ports.
[transport-lan-udp]
type=transport
protocol=udp
bind=0.0.0.0:5060
external_signaling_address=${PHONE_ADDRESS}
external_media_address=${PHONE_ADDRESS}

[transport-lan-tcp]
type=transport
protocol=tcp
bind=0.0.0.0:5060
external_signaling_address=${PHONE_ADDRESS}
external_media_address=${PHONE_ADDRESS}

[transport-gw]
type=transport
protocol=udp
bind=0.0.0.0:5070
external_signaling_address=${PHONE_ADDRESS}
external_media_address=${PHONE_ADDRESS}

[transport-gw-tcp]
type=transport
protocol=tcp
bind=0.0.0.0:5070
external_signaling_address=${PHONE_ADDRESS}
external_media_address=${PHONE_ADDRESS}
