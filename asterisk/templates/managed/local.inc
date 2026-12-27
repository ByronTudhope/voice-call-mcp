[${ENDPOINT}](ep-common)
context=${CONTEXT}
auth=${ENDPOINT}-auth
aors=${ENDPOINT}
media_address=${MEDIA_ADDRESS}
${IDENTITY}

[${ENDPOINT}-auth]
type=auth
auth_type=userpass
username=${USERNAME}
password=${PASSWORD}

[${ENDPOINT}](aor-common)
${EXPIRY}
