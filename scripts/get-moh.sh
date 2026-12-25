#!/usr/bin/env bash
# Download Asterisk's free "opsound" hold music (WAV) into asterisk/moh, used as the default MOH class
# while a call is on hold during a handoff. Replace the files with your own WAVs if you like.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p asterisk/moh
curl -fsSL https://downloads.asterisk.org/pub/telephony/sounds/asterisk-moh-opsound-wav-current.tar.gz | tar -xz -C asterisk/moh
echo "hold music in asterisk/moh: $(ls asterisk/moh/*.wav | wc -l | tr -d ' ') files"
