[${ENDPOINT}-reg]
type=registration
transport=transport-provider-tls
outbound_auth=${ENDPOINT}-auth
server_uri=sip:${HOST}:${PORT}
client_uri=sip:${USERNAME}@${HOST}
contact_user=${USERNAME}
expiration=120
retry_interval=30
forbidden_retry_interval=300
fatal_retry_interval=300
max_retries=100000
auth_rejection_permanent=no
line=yes
endpoint=${ENDPOINT}

[${ENDPOINT}-auth]
type=auth
auth_type=userpass
username=${USERNAME}
password=${PASSWORD}

[${ENDPOINT}](ep-common)
transport=transport-provider-tls
context=${CONTEXT}
${MEDIA}
outbound_auth=${ENDPOINT}-auth
aors=${ENDPOINT}
identify_by=ip
rtp_keepalive=15
media_address=${HOST_LAN_IP}
send_pai=yes
trust_id_outbound=yes
from_user=${USERNAME}
from_domain=${HOST}
callerid="Extension ${NUMBER}" <${NUMBER}>

[${ENDPOINT}]
type=aor
contact=sip:${USERNAME}@${HOST}:${PORT};transport=tls
qualify_frequency=60
max_contacts=1
