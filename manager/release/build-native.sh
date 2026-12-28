#!/usr/bin/env bash
# Provision signing identities on an isolated GitHub Actions runner, build the
# requested native installer, and remove temporary signing material.
set -euo pipefail
umask 077

platform="${1:?Missing platform}"
version="${2:?Missing manager version}"
architecture="${3:?Missing manager architecture}"
output="${4:?Missing package output directory}"
signed="${VOICE_REQUIRE_SIGNING:-0}"
work=""
keychain=""
previous_keychains=()

cleanup() {
  if [ "$platform" = linux ] && [ -n "$work" ]; then
    GNUPGHOME="$work" gpgconf --kill all >/dev/null 2>&1 || true
  fi
  if [ -n "$keychain" ]; then
    if [ "${#previous_keychains[@]}" -gt 0 ]; then
      security list-keychains -d user -s "${previous_keychains[@]}" >/dev/null || true
    fi
    security delete-keychain "$keychain" >/dev/null 2>&1 || true
  fi
  if [ -n "$work" ]; then rm -rf -- "$work"; fi
}
trap cleanup EXIT

if [ "$signed" = 1 ]; then
  : "${RUNNER_TEMP:?Native signing runs on a dedicated CI runner}"
  : "${VOICE_RELEASE_KEY:?Set the trusted release public key}"
  work="$(mktemp -d "$RUNNER_TEMP/voice-native-signing.XXXXXX")"
fi

case "$platform" in
  linux)
    if [ "$signed" = 1 ]; then
      : "${LINUX_SIGNING_PRIVATE_KEY:?Set the Linux package signing key}"
      : "${LINUX_SIGNING_KEY:?Set the Linux package signing fingerprint}"
      export GNUPGHOME="$work"
      printf '%s' "$LINUX_SIGNING_PRIVATE_KEY" | base64 --decode | gpg --batch --import
      gpg --batch --list-secret-keys "$LINUX_SIGNING_KEY" >/dev/null
      unset LINUX_SIGNING_PRIVATE_KEY
    else
      unset LINUX_SIGNING_KEY
    fi
    bash manager/packaging/build-linux.sh "$version" "$architecture" "$output"
    ;;
  darwin)
    if [ "$signed" = 1 ]; then
      : "${MACOS_SIGNING_P12:?Set the macOS Developer ID identity archive}"
      : "${MACOS_SIGNING_PASSWORD:?Set the macOS identity archive password}"
      : "${MACOS_APPLICATION_IDENTITY:?Set the Developer ID Application identity}"
      : "${MACOS_INSTALLER_IDENTITY:?Set the Developer ID Installer identity}"
      : "${MACOS_NOTARY_KEY:?Set the macOS notary API key}"
      : "${MACOS_NOTARY_KEY_ID:?Set the macOS notary key identifier}"
      : "${MACOS_NOTARY_ISSUER:?Set the macOS notary issuer identifier}"
      printf '%s' "$MACOS_SIGNING_P12" | base64 -D > "$work/identity.p12"
      printf '%s' "$MACOS_NOTARY_KEY" | base64 -D > "$work/notary.p8"
      while IFS= read -r line; do
        [ -z "$line" ] || previous_keychains+=("${line#*\"}")
      done < <(security list-keychains -d user | sed 's/"$//')
      keychain="$work/release.keychain-db"
      keychain_password="$(openssl rand -hex 24)"
      security create-keychain -p "$keychain_password" "$keychain"
      security set-keychain-settings -lut 7200 "$keychain"
      security unlock-keychain -p "$keychain_password" "$keychain"
      if [ "${#previous_keychains[@]}" -gt 0 ]; then
        security list-keychains -d user -s "$keychain" "${previous_keychains[@]}"
      else
        security list-keychains -d user -s "$keychain"
      fi
      security import "$work/identity.p12" -P "$MACOS_SIGNING_PASSWORD" -k "$keychain" \
        -T /usr/bin/codesign -T /usr/bin/productbuild -T /usr/bin/productsign
      security set-key-partition-list -S apple-tool:,apple: -s -k "$keychain_password" "$keychain"
      export MACOS_NOTARY_PROFILE=voice-call-manager-release
      export MACOS_NOTARY_KEYCHAIN="$keychain"
      xcrun notarytool store-credentials "$MACOS_NOTARY_PROFILE" \
        --key "$work/notary.p8" --key-id "$MACOS_NOTARY_KEY_ID" \
        --issuer "$MACOS_NOTARY_ISSUER" --keychain "$keychain"
      rm -f -- "$work/identity.p12" "$work/notary.p8"
      unset MACOS_SIGNING_P12 MACOS_SIGNING_PASSWORD MACOS_NOTARY_KEY keychain_password
    else
      unset MACOS_APPLICATION_IDENTITY MACOS_INSTALLER_IDENTITY MACOS_NOTARY_PROFILE MACOS_NOTARY_KEYCHAIN
    fi
    bash manager/packaging/build-macos.sh "$version" "$architecture" "$output"
    ;;
  *)
    printf '%s\n' 'Unknown native package platform.' >&2
    exit 1
    ;;
esac
