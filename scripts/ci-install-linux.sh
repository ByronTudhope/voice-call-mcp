#!/usr/bin/env bash
# Run only on a disposable host. These checks use the real package manager.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted && ${RUNNER_OS:-} == Linux ]]
sh scripts/test-linux-setup.sh
out="$RUNNER_TEMP/packages"
unit=voice-call-manager.service
data="$HOME/.config/Voice Call MCP"
[[ ! -e "$data" && ! -e /usr/bin/voice-call-manager && ! -L /usr/bin/voice-call-manager ]]

export GOCACHE="$RUNNER_TEMP/installer-go-cache"
bash manager/release/build-native.sh linux 0.0.0-dev.1 amd64 "$out"

echo 'Signing the upgrade, repository metadata and manifest with disposable test keys'
(
  export GNUPGHOME
  GNUPGHOME=$(mktemp -d "$RUNNER_TEMP/sign-test.XXXXXXXX")
  trap 'gpgconf --kill all || true; rm -rf -- "$GNUPGHOME"' EXIT
  gpg --batch --pinentry-mode loopback --passphrase '' --quick-generate-key \
    'Installer CI <installer@example.invalid>' ed25519 cert 1d
  export LINUX_SIGNING_KEY VOICE_RELEASE_KEY
  LINUX_SIGNING_KEY=$(gpg --batch --with-colons --list-secret-keys | awk -F: '$1 == "fpr" {print $10; exit}')
  gpg --batch --pinentry-mode loopback --passphrase '' --quick-add-key "$LINUX_SIGNING_KEY" rsa3072 sign 1d
  openssl genpkey -algorithm ed25519 -out "$GNUPGHOME/release.pem"
  VOICE_RELEASE_KEY=$(openssl pkey -in "$GNUPGHOME/release.pem" -pubout -outform DER | tail -c 32 | base64 -w0)
  version=0.0.0-dev.2
  signed="$RUNNER_TEMP/signed-upgrade"
  LINUX_SIGNING_PRIVATE_KEY=$(gpg --batch --export-secret-subkeys "$LINUX_SIGNING_KEY" | base64 -w0) \
    VOICE_REQUIRE_SIGNING=1 bash manager/release/build-native.sh linux "$version" amd64 "$signed"
  bash manager/packaging/build-linux-repos.sh development "$signed" "$RUNNER_TEMP/repositories"
  repo="$RUNNER_TEMP/repositories/development"
  cp "$repo/voice-call-mcp.asc" "$out/"
  pub="$repo/apt/voice-call-mcp.gpg"
  gpgv --keyring "$pub" "$repo/apt/dists/development/InRelease"
  xml="$repo/rpm/x86_64/repodata/repomd.xml"
  gpgv --keyring "$pub" "$xml.asc" "$xml"
  cd manager
  VOICE_RELEASE_SIGNING_KEY=$(openssl pkey -in "$GNUPGHOME/release.pem" -outform DER | tail -c 32 | base64 -w0) \
    go run ./release/cmd/manifest sign -channel development -version "$version" -manager-version "$version" \
      -repository "$GITHUB_REPOSITORY" -commit "$GITHUB_SHA" \
      -bridge-image "ghcr.io/${GITHUB_REPOSITORY,,}@sha256:$(printf '%064d' 1)" \
      -compatibility ../bridge/update-compat.json -packages "$signed" -output "$RUNNER_TEMP/test-manifest"
  go run ./release/cmd/manifest verify -channel development -metadata "$RUNNER_TEMP/test-manifest" -packages "$signed"
  mv "$signed"/* "$out/"
)

echo 'Installing, upgrading and removing the RPM on AlmaLinux'
docker run --rm --network none --mount "type=bind,src=$out,dst=/packages,readonly" \
  --entrypoint /bin/bash almalinux/9-init@sha256:6de7473609dba81c4d4dd93e47deebb7fbb0fa2c5bc79f965b024b67ad8ec5b9 -euc '
  rpm --import /packages/voice-call-mcp.asc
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
voice-call-manager status --json | jq -e '.version=="0.0.0-dev.1" and .channel=="development" and .state=="absent" and .engineState=="ready"'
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
