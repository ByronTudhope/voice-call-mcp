#!/usr/bin/env bash
# Run only on a disposable host. These checks use the real package manager.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted && ${RUNNER_OS:-} == Linux ]]
out="$RUNNER_TEMP/packages"
unit=voice-call-manager.service
data="$HOME/.config/Voice Call MCP"
[[ ! -e "$data" && ! -e /usr/bin/voice-call-manager && ! -L /usr/bin/voice-call-manager ]]

export GOCACHE="$RUNNER_TEMP/installer-go-cache"
for n in 1 2; do
  bash manager/release/build-native.sh linux "0.0.0-dev.$n" amd64 "$out"
done

echo 'Installing, upgrading and removing the RPM on AlmaLinux'
docker run --rm --network none --mount "type=bind,src=$out,dst=/packages,readonly" \
  --entrypoint /bin/bash almalinux/9-init@sha256:6de7473609dba81c4d4dd93e47deebb7fbb0fa2c5bc79f965b024b67ad8ec5b9 -euc '
  for n in 1 2; do
    rpm -U "/packages/voice-call-manager_0.0.0-dev.${n}_linux_amd64.rpm"
    voice-call-manager status --offline --json | grep -Fq "\"version\":\"0.0.0-dev.$n\""
  done
  rpm -e voice-call-manager
  test ! -e /usr/lib/voice-call-mcp/voice-call-manager'

echo 'Installing the DEB and starting the user service on Ubuntu'
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
sudo systemctl start "user@$(id -u).service"
sudo dpkg -i "$out/voice-call-manager_0.0.0-dev.1_linux_amd64.deb"
voice-call-manager status --json | jq -e '.version=="0.0.0-dev.1" and .state=="absent" and .engineState=="ready"'
test -x /usr/bin/voice-call-mcp
test -f /usr/share/applications/voice-call-mcp.desktop
systemctl --user daemon-reload
voice-call-manager startup on --json | jq -e '.startup'
systemctl --user start "$unit"
systemctl --user is-active "$unit"
printf 'retained\n' > "$data/installer-test"

echo 'Upgrading the DEB and verifying service replacement'
sudo dpkg -i "$out/voice-call-manager_0.0.0-dev.2_linux_amd64.deb"
voice-call-manager status --offline --json | jq -e '.version=="0.0.0-dev.2" and .startup'
pid=$(systemctl --user show --property MainPID --value "$unit")
test "$(readlink "/proc/$pid/exe")" = /usr/lib/voice-call-mcp/voice-call-manager

echo 'Removing the DEB and checking that startup is unregistered and data remains'
sudo dpkg -r voice-call-manager
systemctl --user daemon-reload
test ! -L /usr/bin/voice-call-manager
test ! -e /usr/lib/systemd/user/"$unit"
test ! -L "$HOME/.config/systemd/user/default.target.wants/$unit"
test ! -e "/proc/$pid/exe"
grep -Fxq retained "$data/installer-test"
