[transport-provider-tls]
type=transport
protocol=tls
bind=${HOST_LAN_IP}:5061
method=tlsv1_2
verify_server=yes
ca_list_file=/etc/ssl/certs/ca-certificates.crt
