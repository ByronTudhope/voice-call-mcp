#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
for channel in development beta stable; do
  for windows in true false; do
    for macos in true false; do
      if [[ "$channel" != beta && "$windows:$macos" != false:false ]]; then
        if bash release-signing.sh "$channel" "$windows" "$macos" 2>/dev/null; then exit 1; fi
        continue
      fi
      output=$(bash release-signing.sh "$channel" "$windows" "$macos")
      policy=$(head -1 <<< "$output")
      warning=$(tail -1 <<< "$output")
      for platform in linux windows darwin; do
        signed=1
        label=Linux
        case "$platform" in
          windows) label=Windows; if [[ "$windows" == true ]]; then signed=0; fi ;;
          darwin) label=macOS; if [[ "$macos" == true ]]; then signed=0; fi ;;
        esac
        if [[ "$channel" == development ]]; then signed=0; fi
        [[ "$policy" == *"\"$platform\":\"$signed\""* ]]
        if [[ "$signed" == 0 ]]; then
          [[ "$warning" == *"$label"* && "$warning" == *"signed manifest"* ]]
        else
          [[ "$warning" != *"$label"* ]]
        fi
      done
    done
  done
done
if bash release-signing.sh beta '' false 2>/dev/null; then exit 1; fi
