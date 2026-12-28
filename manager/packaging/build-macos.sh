#!/bin/bash
set -euo pipefail

usage() { echo 'Usage: build-macos.sh VERSION {arm64|amd64} OUTPUT_DIR' >&2; exit 2; }
[[ $# == 3 ]] || usage
version=$1 arch=$2
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+(-(beta|dev)\.[0-9]+)?$ ]] || usage
case $arch in arm64) swift_arch=arm64;; amd64) swift_arch=x86_64;; *) usage;; esac
[[ $(uname -s) == Darwin ]] || { echo 'Run the macOS package build on macOS.' >&2; exit 1; }

root=$(cd "$(dirname "$0")/.." && pwd -P)
mkdir -p "$3"
out=$(cd "$3" && pwd -P)
name="voice-call-manager_${version}_darwin_${arch}"
if [[ -e "$out/$name.dmg" || -e "$out/$name.pkg" || -e "$out/$name.pkg.sparkle.xml" ]]; then
    echo 'Choose an output directory without these packages.' >&2; exit 1
fi

app_identity=${MACOS_APPLICATION_IDENTITY:-}
pkg_identity=${MACOS_INSTALLER_IDENTITY:-}
notary_profile=${MACOS_NOTARY_PROFILE:-}
release_key=${VOICE_RELEASE_KEY:-}
sparkle=${SPARKLE_FRAMEWORK_PATH:-}
if [[ ${VOICE_REQUIRE_SIGNING:-0} == 1 && ( -z $app_identity || -z $pkg_identity || -z $notary_profile || -z $release_key ) ]]; then
    echo 'A release requires Developer ID application and installer identities, notarization and the release verification key.' >&2
    exit 1
fi
if [[ -n $notary_profile && ( -z $app_identity || -z $pkg_identity ) ]]; then
    echo 'Notarization requires Developer ID application and installer identities.' >&2
    exit 1
fi
if [[ -n $sparkle && ( ! -f $sparkle/Sparkle || -z ${SPARKLE_PUBLIC_ED_KEY:-} || -z ${SPARKLE_PRIVATE_ED_KEY:-} ||
    -z ${VOICE_RELEASE_REPOSITORY:-} || -z ${VOICE_RELEASE_TAG:-} ) ]]; then
    echo 'Sparkle requires a framework, its distinct signing key pair, and the release repository and tag.' >&2
    exit 1
fi

work=$(mktemp -d "${TMPDIR:-/tmp}/voice-call-macos.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
bundle="$work/image/Voice Call MCP.app"
bin="$bundle/Contents/MacOS"
resources="$bundle/Contents/Resources"
mkdir -p "$bin" "$resources"
cp "$root/native/macos/Info.plist" "$bundle/Contents/Info.plist"
cp "$root/native/macos/manager.plist" "$resources/manager.plist"
build_version=${version%%-*}
case $version in *-dev.*) build_version+="d${version##*.}";; *-beta.*) build_version+="b${version##*.}";; esac
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString ${version%%-*}" -c "Set :CFBundleVersion $build_version" \
    -c "Set :VoiceCallReleaseVersion $version" "$bundle/Contents/Info.plist"

swift_flags=(-O -target "$swift_arch-apple-macosx13.0")
if [[ -n $sparkle ]]; then
    frameworks="$bundle/Contents/Frameworks"
    mkdir "$frameworks"
    ditto "$sparkle" "$frameworks/Sparkle.framework"
    for license_dir in "$sparkle/.." "$sparkle/../../.."; do
        if [[ -f "$license_dir/LICENSE" ]]; then cp "$license_dir/LICENSE" "$resources/Sparkle-LICENSE.txt"; break; fi
    done
    [[ -f "$resources/Sparkle-LICENSE.txt" ]] || { echo 'The Sparkle archive license is missing.' >&2; exit 1; }
    /usr/libexec/PlistBuddy \
        -c "Add :SUPublicEDKey string $SPARKLE_PUBLIC_ED_KEY" \
        -c 'Add :SUEnableAutomaticChecks bool false' -c 'Add :SUAllowsAutomaticUpdates bool false' \
        -c 'Add :SUAllowsPackageUpdates bool true' -c 'Add :SUVerifyUpdateBeforeExtraction bool true' \
        -c 'Add :SURequireSignedFeed bool true' -c 'Add :SURequireFeedBundleIdentifier bool true' \
        -c 'Add :NSAppTransportSecurity dict' -c 'Add :NSAppTransportSecurity:NSAllowsLocalNetworking bool true' \
        "$bundle/Contents/Info.plist"
    swift_flags+=(-D SPARKLE_ENABLED -F "$frameworks" -Xlinker -rpath -Xlinker '@executable_path/../Frameworks')
fi

(
    cd "$root"
    GOCACHE="${GOCACHE:-$work/go-cache}" CGO_ENABLED=0 GOOS=darwin GOARCH="$arch" go build -trimpath \
        -ldflags="-X main.releaseKey=$release_key -X main.managerVersion=$version" -o "$bin/voice-call-manager" .
    if [[ -n $sparkle ]]; then
        GOCACHE="${GOCACHE:-$work/go-cache}" CGO_ENABLED=0 GOOS=darwin GOARCH="$arch" go build -trimpath \
            -o "$bin/voice-call-sparkle-handoff" ./cmd/sparkle-handoff
    fi
)
export CLANG_MODULE_CACHE_PATH="$work/swift-cache"
swiftc "${swift_flags[@]}" "$root/native/macos/Manager.swift" "$root/native/macos/SparkleHandoff.swift" \
    "$root/native/macos/main.swift" -o "$bin/VoiceCallMCP"
for executable in "$bin/VoiceCallMCP" "$bin/voice-call-manager"; do
    lipo -verify_arch "$swift_arch" "$executable"
done
swift "$root/packaging/macos/icon.swift" "$resources/AppIcon.icns"

sign=(--force --sign "${app_identity:--}")
if [[ -n $app_identity ]]; then sign+=(--timestamp --options runtime); fi
codesign "${sign[@]}" --identifier com.voicecallmcp.embedded-manager "$bin/voice-call-manager"
if [[ -n $sparkle ]]; then
    codesign "${sign[@]}" --identifier com.voicecallmcp.sparkle-handoff "$bin/voice-call-sparkle-handoff"
    framework_version="$frameworks/Sparkle.framework/Versions/Current"
    codesign "${sign[@]}" --preserve-metadata=identifier,entitlements "$framework_version/Autoupdate"
    while IFS= read -r -d '' helper; do
        codesign "${sign[@]}" --preserve-metadata=identifier,entitlements "$helper"
    done < <(find "$frameworks/Sparkle.framework/Versions" -depth -type d \( -name '*.app' -o -name '*.xpc' \) -print0)
    codesign "${sign[@]}" --preserve-metadata=identifier,entitlements "$framework_version"
fi
codesign "${sign[@]}" "$bundle"
codesign --verify --deep --strict "$bundle"

notarize() {
    local item=$1 staple_to=$2
    local args=(--keychain-profile "$notary_profile")
    if [[ -n ${MACOS_NOTARY_KEYCHAIN:-} ]]; then args+=(--keychain "$MACOS_NOTARY_KEYCHAIN"); fi
    xcrun notarytool submit "$item" --wait "${args[@]}"
    xcrun stapler staple "$staple_to"
}
if [[ -n $notary_profile ]]; then
    ditto -c -k --keepParent "$bundle" "$work/notarize-app.zip"
    notarize "$work/notarize-app.zip" "$bundle"
fi

ln -s /Applications "$work/image/Applications"
hdiutil create -volname 'Voice Call MCP' -srcfolder "$work/image" -fs HFS+ -format UDZO "$work/$name.dmg"
if [[ -n $app_identity ]]; then codesign --sign "$app_identity" --timestamp "$work/$name.dmg"; fi

pkg_args=(--component "$bundle" --install-location /Applications --identifier com.voicecallmcp.pkg --version "${version%%-*}"
    --scripts "$root/packaging/macos/scripts")
if [[ -n $pkg_identity ]]; then pkg_args+=(--sign "$pkg_identity"); fi
pkgbuild "${pkg_args[@]}" "$work/$name.pkg"
if [[ -n $notary_profile ]]; then
    notarize "$work/$name.dmg" "$work/$name.dmg"
    notarize "$work/$name.pkg" "$work/$name.pkg"
fi
if [[ -n $sparkle ]]; then
    (
        cd "$root"
        GOCACHE="${GOCACHE:-$work/go-cache}" go run ./packaging/cmd/sparkle-feed "$work/$name.pkg" \
            "$version" "$VOICE_RELEASE_REPOSITORY" "$VOICE_RELEASE_TAG"
    )
    mv "$work/$name.pkg.sparkle.xml" "$out/"
fi

mv "$work/$name.dmg" "$work/$name.pkg" "$out/"
printf '%s\n' "$out/$name.dmg" "$out/$name.pkg"
