#!/usr/bin/env bash
# Run once on the Asterisk host. The bridge only needs the shared directory.
set -euo pipefail
shared=${1:?Usage: install-pbx-includes.sh /absolute/shared/directory [asterisk-config-directory]}
config=${2:-/etc/asterisk}
[[ $shared == /* && -d $shared && $shared != *[\"$'\r\n']* ]] || {
  echo 'Choose an absolute path to the shared directory.' >&2
  exit 1
}
for file in pjsip.conf extensions.conf; do
  [[ -f $config/$file && -w $config/$file ]] || { echo "Cannot update $config/$file" >&2; exit 1; }
done
for file in pjsip.conf extensions.conf; do
  path=${shared%/}/voice-call-$file
  # An empty file lets Asterisk start before the first publication.
  if [[ ! -e $path ]]; then (umask 077; set -C; : > "$path"); fi
  if ! grep -Fxq "#include \"$path\"" "$config/$file"; then
    printf '\n#include "%s"\n' "$path" >> "$config/$file"
  fi
done
