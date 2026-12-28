#!/usr/bin/env bash
# Render asterisk/templates/*.tmpl -> asterisk/etc/*.conf using values from .env.
# Asterisk config files can't read environment variables, so values are substituted here.
# asterisk/etc is git-ignored and chmod 700. Nothing secret is printed.
#   ENV_FILE=path   use another env file (default .env)
#   OUT_DIR=path    write somewhere else (default asterisk/etc)
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
ENV_FILE="${ENV_FILE:-.env}"
[ -f "$ENV_FILE" ] || { echo "No .env - run ./scripts/init-env.sh first" >&2; exit 1; }
case "$ENV_FILE" in /*) ;; *) ENV_FILE="./$ENV_FILE";; esac
unset PHONE_SYSTEM_REVISION VOICEMAIL_EXTENSION
# Only import keys used by Asterisk. Never evaluate .env as shell code.
while IFS= read -r line || [ -n "$line" ]; do
  line="${line%$'\r'}"
  key="${line%%=*}"
  case "$key" in
    PHONE_SYSTEM_REVISION|HOST_LAN_IP|ARI_USER|ARI_PASSWORD|MEDIA_WS_PASSWORD|SIP_[0-9][0-9][0-9][0-9]_PASSWORD|\
    ANDROID_GW_ENABLED|ANDROID_GW_ENDPOINT|ANDROID_GW_USERNAME|ANDROID_GW_PASSWORD|\
    HT813_GW_ENABLED|HT813_GW_USERNAME|HT813_GW_PASSWORD|SIPERB_ENABLED|SIPERB_HOST|\
    SIPERB_SBC_IP|SIPERB_USERNAME|SIPERB_PASSWORD|ENABLE_REAL_WORLD_DIALLING|\
    GW_DIAL_FORMAT|SCREENED_RING_EXTENSION|VOICEMAIL_EXTENSION|HOME_COUNTRY_CODE|DENIED_PREFIXES|\
    PSTN_NATIONAL_PREFIX|PSTN_INTERNATIONAL_PREFIX) ;;
    *) continue ;;
  esac
  [[ "$key" =~ ^[A-Z0-9_]+$ && "$line" == *=* ]] || exit 1
  value="${line#*=}"
  case "$value" in
    \"*\"|\'*\') value="${value:1:${#value}-2}" ;;
  esac
  export "$key=$value"
done < "$ENV_FILE"
for key in ANDROID_GW_ENABLED HT813_GW_ENABLED SIPERB_ENABLED ENABLE_REAL_WORLD_DIALLING; do
  case "$(printf '%s' "${!key:-false}" | tr '[:upper:]' '[:lower:]')" in
    true|yes|on|1) export "$key=true" ;;
    false|no|off|0) export "$key=false" ;;
    *) echo "Invalid boolean for $key" >&2; exit 1 ;;
  esac
done
export PSTN_NATIONAL_PREFIX="${PSTN_NATIONAL_PREFIX-0}" PSTN_INTERNATIONAL_PREFIX="${PSTN_INTERNATIONAL_PREFIX:-00}"
[[ "$PSTN_NATIONAL_PREFIX" =~ ^[0-9]{0,5}$ && "$PSTN_INTERNATIONAL_PREFIX" =~ ^[0-9]{1,5}$ ]] ||
  { echo "Invalid PSTN prefix" >&2; exit 1; }
OUT="${OUT_DIR:-asterisk/etc}"

# Defaults for optional values used in templates.
export ANDROID_GW_ENABLED="${ANDROID_GW_ENABLED:-false}" HT813_GW_ENABLED="${HT813_GW_ENABLED:-false}"
export SIPERB_ENABLED="${SIPERB_ENABLED:-false}" ENABLE_REAL_WORLD_DIALLING="${ENABLE_REAL_WORLD_DIALLING:-false}"
export ANDROID_GW_USERNAME="${ANDROID_GW_USERNAME:-android-gw}" HT813_GW_USERNAME="${HT813_GW_USERNAME:-ht813-gw}"
export ANDROID_GW_ENDPOINT="${ANDROID_GW_ENDPOINT:-android-gw}" GW_DIAL_FORMAT="${GW_DIAL_FORMAT:-e164}"
export SCREENED_RING_EXTENSION="${SCREENED_RING_EXTENSION:-}" ARI_USER="${ARI_USER:-grokbridge}"
[[ "$ARI_USER" =~ ^[A-Za-z0-9_.-]+$ ]] || { echo 'Invalid ARI user' >&2; exit 1; }
case "$SCREENED_RING_EXTENSION" in
  agent|voicemail|busy) SCREENED_RING_EXTENSION='' ;;
  *) [[ "$SCREENED_RING_EXTENSION" =~ ^([0-9]{3,7})?$ ]] || { echo 'Invalid screening extension' >&2; exit 1; } ;;
esac
HOME_COUNTRY_CODE="$(printf '%s' "${HOME_COUNTRY_CODE:-}" | tr -cd '0-9')"
export HOME_COUNTRY_CODE HOME_CC_LEN="${#HOME_COUNTRY_CODE}"
# Dialplan regex for DENIED_PREFIXES (premium/short-code ranges refused when an owner device dials out).
DENIED_PREFIXES_RE="$(printf '%s' "${DENIED_PREFIXES:-+1900,+1976,+449,+4470,+971900,+881,+882,+883,+979}" | sed 's/+//g; s/,/|/g')"
export DENIED_PREFIXES_RE

# Refuse to render with empty required values.
required=(HOST_LAN_IP ARI_PASSWORD MEDIA_WS_PASSWORD)
if [ -z "${PHONE_SYSTEM_REVISION:-}" ]; then
  required+=(SIP_1001_PASSWORD SIP_1003_PASSWORD SIP_1005_PASSWORD)
  export VOICEMAIL_ROUTE=''
  if [ -n "${VOICEMAIL_EXTENSION:-}" ]; then
    [[ "$VOICEMAIL_EXTENSION" =~ ^[1-9][0-9]{2,5}$ && ! "$VOICEMAIL_EXTENSION" =~ ^(600|100[12356])$ ]] ||
      { echo 'Choose an unused 3–6 digit voicemail extension' >&2; exit 1; }
    VOICEMAIL_ROUTE="exten => $VOICEMAIL_EXTENSION,1,Stasis(grok-bridge,voicemail)
 same => n,Hangup()"
  fi
fi
for key in "${required[@]}"; do
  [ -n "${!key:-}" ] || { echo "render: $key is empty in $ENV_FILE - run ./scripts/init-env.sh or set it" >&2; exit 1; }
done
[[ "$HOST_LAN_IP" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || { echo 'Invalid PBX IPv4 address' >&2; exit 1; }
IFS=. read -r -a host_octets <<< "$HOST_LAN_IP"
for octet in "${host_octets[@]}"; do
  [[ "$octet" =~ ^(0|[1-9][0-9]{0,2})$ ]] && (( octet <= 255 )) ||
    { echo 'Invalid PBX IPv4 address' >&2; exit 1; }
done
(( host_octets[0] > 0 && host_octets[0] < 224 )) || { echo 'Invalid PBX IPv4 address' >&2; exit 1; }
if [ -n "${PHONE_SYSTEM_REVISION:-}" ]; then
  mkdir -p "$OUT"
  chmod 700 "$OUT"
  node scripts/render-phones.ts "$(dirname "$ENV_FILE")/data" "$OUT"
  # Replace stale legacy includes even though managed pjsip.conf doesn't use them.
  ANDROID_GW_ENABLED=false
  HT813_GW_ENABLED=false
  SIPERB_ENABLED=false
fi
[ "$ANDROID_GW_ENABLED" != true ] || [ -n "${ANDROID_GW_PASSWORD:-}" ] || { echo "render: ANDROID_GW_PASSWORD is empty (ANDROID_GW_ENABLED=true)" >&2; exit 1; }
[ "$HT813_GW_ENABLED" != true ] || [ -n "${HT813_GW_PASSWORD:-}" ] || { echo "render: HT813_GW_PASSWORD is empty (HT813_GW_ENABLED=true)" >&2; exit 1; }
if [ "$SIPERB_ENABLED" = true ]; then
  for key in SIPERB_HOST SIPERB_SBC_IP SIPERB_USERNAME SIPERB_PASSWORD; do
    [ -n "${!key:-}" ] || { echo "render: $key is empty in $ENV_FILE (SIPERB_ENABLED=true)" >&2; exit 1; }
  done
fi

mkdir -p "$OUT"
chmod 700 "$OUT"
for t in asterisk/templates/*.tmpl; do
  name="$(basename "$t" .tmpl)"
  out="$OUT/$name"
  if [ -n "${PHONE_SYSTEM_REVISION:-}" ] && { [ "$name" = "pjsip.conf" ] || [ "$name" = "extensions.conf" ]; }; then
    continue
  fi
  if [ "$name" = "pjsip_android_gw.conf" ] && [ "$ANDROID_GW_ENABLED" != "true" ]; then
    printf '; Android gateway disabled (ANDROID_GW_ENABLED != true)\n' > "$out"
  elif [ "$name" = "pjsip_siperb.conf" ] && [ "$SIPERB_ENABLED" != "true" ]; then
    printf '; Siperb disabled (SIPERB_ENABLED != true)\n' > "$out"
  elif [ "$name" = "pjsip_ht813_gw.conf" ] && [ "$HT813_GW_ENABLED" != "true" ]; then
    printf '; HT813 gateway disabled (HT813_GW_ENABLED != true)\n' > "$out"
  else
    # \${NAME} in a template = literal Asterisk ${NAME} (e.g. \${EXTEN}); not substituted.
    perl -pe 's/\\\$\{/\x00{/g; s/\$\{([A-Z0-9_]+)\}/defined $ENV{$1} ? $ENV{$1} : die "render: $1 is not set in .env\n"/ge; s/\x00\{/\${/g' "$t" > "$out"
  fi
  chmod 600 "$out"
done
echo "rendered $(ls "$OUT" | wc -l | tr -d ' ') files into $OUT"
