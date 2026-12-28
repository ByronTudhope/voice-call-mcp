#!/usr/bin/env bash
# Exercise the image built from this checkout. No host ports, phone lines or live credentials.
set -euo pipefail
umask 077
root=$(cd "$(dirname "$0")/.." && pwd)
image=${1:?Pass the local bridge image to test}
work=$(mktemp -d "${TMPDIR:-/tmp}/voice-ci.XXXXXXXX")
pbx= mock= bridge=
cleanup() {
  local result=$? id
  if (( result != 0 )); then
    for id in "$bridge" "$mock"; do
      if [[ -n "$id" ]]; then docker logs --tail 40 "$id" 2>&1 || true; fi
    done
  fi
  for id in "$bridge" "$mock" "$pbx"; do
    if [[ -n "$id" ]]; then docker rm -fv "$id" >/dev/null || true; fi
  done
  rm -rf -- "$work"
}
trap cleanup EXIT

# Only seed a disposable installation from shipped templates. Never load a local .env.
cd "$work"
unset ENV_FILE OUT_DIR COMPOSE_FILE COMPOSE_ENV_FILES
mkdir scripts prompts asterisk test
cp "$root"/bridge/test/{sip-ua,phone-audio,e2e,inbound-hangup,inbound-delay}.ts test/
cp "$root"/scripts/{init-env,render-config}.sh scripts/
cp "$root"/prompts/{base,operator-rules}.md prompts/
cp -R "$root/asterisk/templates" asterisk/
cp "$root"/{.env.example,docker-compose.yml} .
./scripts/init-env.sh
perl -pi -e 's/^HOST_LAN_IP=.*/HOST_LAN_IP=127.0.0.2/; s/^E2E_ISOLATED=.*/E2E_ISOLATED=true/; s/^VOICEMAIL_EXTENSION=.*/VOICEMAIL_EXTENSION=3199/' .env
for setting in VOICEMAIL_EXTENSION=3199 GROK_MODE=mock ENABLE_REAL_WORLD_DIALLING=false ANDROID_GW_ENABLED=false \
               HT813_GW_ENABLED=false SIPERB_ENABLED=false XAI_API_KEY= CALL_WEBHOOK_URL=; do
  grep -Fxq "$setting" .env || { echo "Unsafe test configuration: ${setting%%=*}" >&2; exit 1; }
done
./scripts/render-config.sh
# Loopback SIP needs no WebRTC candidates. An offline PBX cannot reach the public STUN server.
perl -pi -e 's/^icesupport=.*/icesupport=no/; s/^stunaddr=.*//' asterisk/etc/rtp.conf
docker compose -f docker-compose.yml --env-file .env --profile mock config --format json |
  jq -r '.services.bridge.environment | to_entries[] | "\(.key)=\(.value)"' > bridge.env

# All containers share one loopback interface with no route to the internet.
pbx=$(docker create --network none --entrypoint /bin/sh andrius/asterisk:22.12.0_debian-trixie -ec '
  mkdir -p /var/lib/asterisk/db
  chown -R asterisk:asterisk /etc/asterisk /var/lib/asterisk/db
  exec /usr/local/bin/entrypoint.sh /usr/sbin/asterisk -f -U asterisk -p')
docker cp asterisk/etc/. "$pbx:/etc/asterisk/"
docker start "$pbx" >/dev/null
network="container:$pbx"
mock=$(docker run -d --network "$network" -e MOCK_HOST=127.0.0.1 "$image" node src/mock-grok.ts)
bridge=$(docker create --network "$network" --user "$(id -u):$(id -g)" --env-file bridge.env "$image")
# Docker Desktop may not share the host temporary directory with its Linux VM.
docker cp -a data "$bridge:/data"
docker cp -a prompts "$bridge:/prompts"
docker cp -a .env "$bridge:/.env"
docker cp -a test "$bridge:/app/test"
docker start "$bridge" >/dev/null

# Wait for ARI registration, not just a running process.
docker exec "$bridge" node --input-type=module -e '
  for (let i = 0; i < 30; i++) {
    try {
      const response = await fetch("http://127.0.0.1:8790/healthz", {signal: AbortSignal.timeout(1000)});
      if (response.ok && (await response.json()).ari) process.exit(0);
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw Error("Bridge did not connect to Asterisk");
'

docker exec "$bridge" sh -ec '
  node --version
  node test/sip-ua.ts register
  node test/sip-ua.ts echo
  node test/e2e.ts
  node test/inbound-hangup.ts
  node test/inbound-delay.ts
'
channels=$(docker exec "$pbx" asterisk -rx 'core show channels count')
echo "$channels"
grep -q '^0 active channels' <<< "$channels"
