#!/usr/bin/env bash
# Emit GitHub Actions outputs. Only an explicit beta choice can waive a signature.
set -euo pipefail
linux=1
darwin=1
windows=1
case "$1:$2:$3" in
  stable:false:false|beta:false:false) ;;
  beta:true:false) windows=0 ;;
  beta:false:true) darwin=0 ;;
  beta:true:true) windows=0; darwin=0 ;;
  development:false:false) linux=0; darwin=0; windows=0 ;;
  *) echo "Unsigned installer exceptions are only available for beta releases." >&2; exit 1 ;;
esac

warning=''
if [[ "$linux" == 0 ]]; then warning=' Linux packages are unsigned.'; fi
if [[ "$windows" == 0 ]]; then warning+=' Windows installers are unsigned and SmartScreen may warn about an unknown publisher.'; fi
if [[ "$darwin" == 0 ]]; then warning+=' macOS installers lack Developer ID signing and notarization. Gatekeeper may block installation.'; fi
if [[ -n "$warning" ]]; then warning="**Installer warning**$warning Verify downloads against the signed manifest before opening them."; fi
printf 'signing={"linux":"%s","darwin":"%s","windows":"%s"}\n' "$linux" "$darwin" "$windows"
printf 'warning=%s\n' "$warning"
