#!/usr/bin/env bash
# Called only with the synthetic files from phone-system-check.ts.
set -euo pipefail
out=${1:?}
mobile=${2:?}
desk=${3:?}
business=${4:?}
personal=${5:?}
pbx=$(docker create --network none --entrypoint /bin/sh andrius/asterisk:22.12.0_debian-trixie -ec '
  mkdir -p /var/lib/asterisk/db
  sed -i "s/^icesupport=.*/icesupport=no/;s/^stunaddr=.*//" /etc/asterisk/rtp.conf
  chown -R asterisk:asterisk /etc/asterisk /var/lib/asterisk/db
  exec /usr/local/bin/entrypoint.sh /usr/sbin/asterisk -f -U asterisk -p')
trap 'docker rm -fv "$pbx" >/dev/null' EXIT
docker cp "$out/." "$pbx:/etc/asterisk/"
docker start "$pbx" >/dev/null
pbx_command() { docker exec "$pbx" asterisk -rx "$1"; }
for ((i=0;i<20;i++)); do
  if pbx_command 'core waitfullybooted' >/dev/null 2>&1; then break; fi
  sleep 1
done
pbx_command 'dialplan show globals' | grep -Eq 'VOICE_CALL_REVISION.*[a-f0-9-]{36}'
endpoints=$(pbx_command 'pjsip show endpoints')
for account in 3100 "$mobile" desk-gw studio-gw business-gw personal-gw; do
  grep -Fq "Endpoint:  $account" <<<"$endpoints" || { echo "Account missing: $account"; exit 1; }
done
pbx_command 'dialplan show 3101@from-internal' | grep -F "Dial(PJSIP/$mobile,"
pbx_command 'dialplan show 3200@from-internal' | grep -F 'Stasis(grok-bridge,inbound'
pbx_command "dialplan show from-line-$desk" | grep -F "line-$desk)"
pbx_command "dialplan show from-line-$business" | grep -F '"false" != "true"'
pbx_command "dialplan show from-line-$personal" | grep -F 'Set(SCREENED_TARGET=3100)'
pbx_command "dialplan show screened-ring" | grep -F 'Dial(Local/${SCREENED_TARGET}@from-internal,30)'
pbx_command 'dialplan show owner-dialout' | grep -F "Goto(to-line-$desk,"
pbx_command "dialplan show to-line-$desk" | grep -F '@desk-gw,12,S(180)'
pbx_command "dialplan show to-line-$business" | grep -F '@business-gw,12,S(180)'
pbx_command 'dialplan show scheduled-ring' | grep -F 'Stasis(grok-bridge,inbound'
pbx_command 'core show channels count' | grep -F '0 active channels'
