#!/bin/bash
# Double-click to open the managed installation built from this checkout.
set +x
set -euo pipefail
umask 077
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "$(dirname "$0")/.."
[[ $(uname -s) == Darwin ]] || { echo 'Run this on macOS.' >&2; exit 1; }
export VOICE_MANAGER_HOME="$HOME/Library/Application Support/Voice Call MCP Development"
export DOCKER_CONTEXT=colima
home=$VOICE_MANAGER_HOME
manager="$home/voice-call-manager"
domain="gui/$(id -u)"
label=com.voicecallmcp.manager.development
action=${1:-open}
replaced=false

mkdir -p "$home"
[[ ! -L $home && $(stat -f '%Lp' "$home") == 700 && -O $home ]] ||
    { echo 'Check ownership and permissions on the development folder.' >&2; exit 1; }

case $action in
    status) exec "$manager" status ;;
    stop)
        "$manager" stop
        if launchctl print "$domain/$label" >/dev/null 2>&1; then
            launchctl bootout "$domain/$label"
        fi
        exit ;;
    open|rebuild) ;;
    *) echo 'Usage: scripts/dev-mac.command [open|rebuild|status|stop]' >&2; exit 2 ;;
esac

if ! colima status >/dev/null 2>&1; then
    colima start
fi
[[ $(docker context inspect colima --format '{{.Endpoints.docker.Host}}') == unix://*/.colima/* ]] ||
    { echo 'Select a local Colima socket.' >&2; exit 1; }

if [[ $action == rebuild || ! -x $manager || ! -e $home/installation.json ]]; then
    work=$(mktemp -d "$home/.build.XXXXXXXX")
    trap 'rm -rf "$work"' EXIT
    commit=$(git rev-parse HEAD)
    version="0.0.0-dev.$(date +%s).g${commit:0:7}"
    image=ghcr.io/byrontudhope/voice-call-mcp:mac-development
    docker --context colima build --provenance=false -q -f manager/release/Dockerfile -t "$image" .
    ref=
    while read -r digest; do
        if [[ $digest == "${image%:*}"@sha256:* ]]; then ref=$digest; break; fi
    done < <(docker --context colima image inspect "$image" --format '{{range .RepoDigests}}{{println .}}{{end}}')
    [[ -n $ref ]] || { echo 'Missing image digest.' >&2; exit 1; }

    # Each build has its own disposable signing key. Only the public half goes in the binary.
    unset VOICE_RELEASE_SIGNING_KEY VOICE_RELEASE_KEY
    read -r public seed < <(node -e '
        const {privateKey} = require("node:crypto").generateKeyPairSync("ed25519")
        const {x, d} = privateKey.export({format:"jwk"})
        console.log(...[x, d].map(k => Buffer.from(k, "base64url").toString("base64")))')
    (
        cd manager
        CGO_ENABLED=0 go build -trimpath -ldflags="-X main.managerVersion=$version -X main.releaseKey=$public" -o "$work/voice-call-manager" .
        codesign --force --sign - --identifier com.voicecallmcp.embedded-manager "$work/voice-call-manager"
        zip -qj "$work/voice-call-manager_${version}_darwin_$(go env GOARCH).zip" "$work/voice-call-manager"
        VOICE_RELEASE_KEY="$public" VOICE_RELEASE_SIGNING_KEY="$seed" go run ./release/cmd/manifest sign \
            -channel development -version "$version" -manager-version "$version" -commit "$commit" \
            -bridge-image "$ref" -compatibility ../bridge/update-compat.json -packages "$work" -output "$work"
    )
    unset seed
    if [[ -e $home/installation.json ]]; then
        "$work/voice-call-manager" start
        "$work/voice-call-manager" check-update --release-dir "$work"
        "$work/voice-call-manager" update --release-dir "$work"
    else
        "$work/voice-call-manager" install --channel development --release-dir "$work" --progress
    fi
    mv -f "$work/voice-call-manager" "$manager"
    replaced=true
else
    "$manager" start
fi

# Use the shipping launchd job for this login session with its own identity and storage.
if ! launchctl print "$domain/$label" >/dev/null 2>&1; then
    plist="$home/manager.plist"
    cp manager/native/macos/manager.plist "$plist"
    plutil -replace Label -string "$label" "$plist"
    plutil -remove ProgramArguments.0 "$plist"
    plutil -insert ProgramArguments.0 -string "$manager" "$plist"
    plutil -insert EnvironmentVariables.VOICE_MANAGER_HOME -string "$home" "$plist"
    launchctl bootstrap "$domain" "$plist"
elif $replaced; then
    # bootout is asynchronous. Keep the job loaded and replace its process
    # just as the signed installer does, so the SIP relay always comes back.
    launchctl kickstart -k "$domain/$label"
else
    launchctl kickstart "$domain/$label"
fi

# The dashboard can be healthy before the manager opens the phone ports.
address=$(plutil -extract Address raw -o - "$home/installation.json")
if [[ -n $address ]]; then
    deadline=$((SECONDS + 30))
    until pid=$(launchctl print "$domain/$label" | awk '/^[[:space:]]*pid = / {print $3; exit}') &&
        [[ -n $pid ]] && /usr/sbin/lsof -nP -a -p "$pid" -iUDP@"$address":5060 >/dev/null; do
        if (( SECONDS >= deadline )); then
            echo "Phone network offline. Check $address in Settings → Phone server/PBX." >&2
            if [[ $action == open ]]; then "$manager" open; fi
            exit 1
        fi
        sleep 0.5
    done
fi
if [[ $action == open ]]; then "$manager" open; fi
