#!/bin/bash
set -euo pipefail

usage() { echo 'Usage: build-linux.sh VERSION {arm64|amd64} OUTPUT_DIR' >&2; exit 2; }
[[ $# == 3 ]] || usage
version=$1 arch=$2
[[ $version =~ ^([0-9]+\.[0-9]+\.[0-9]+)(-(beta|dev)\.([0-9]+))?$ ]] || usage
core_version=${BASH_REMATCH[1]}
channel=${BASH_REMATCH[3]:-}
sequence=${BASH_REMATCH[4]:-}
case $arch in arm64) rpm_arch=aarch64;; amd64) rpm_arch=x86_64;; *) usage;; esac
case $channel in
    dev) deb_version="$core_version~0.dev.$sequence"; rpm_release="0.1.dev.$sequence";;
    beta) deb_version="$core_version~1.beta.$sequence"; rpm_release="0.2.beta.$sequence";;
    *) deb_version=$core_version; rpm_release=1;;
esac
[[ $(uname -s) == Linux ]] || { echo 'Run the Linux package build on Linux.' >&2; exit 1; }

root=$(cd "$(dirname "$0")/.." && pwd -P)
mkdir -p "$3"
out=$(cd "$3" && pwd -P)
name="voice-call-manager_${version}_linux_${arch}"
if [[ -e "$out/$name.deb" || -e "$out/$name.rpm" || -e "$out/$name.deb.asc" ]]; then
    echo 'Choose an output directory without these packages.' >&2; exit 1
fi
signer=${LINUX_SIGNING_KEY:-}
release_key=${VOICE_RELEASE_KEY:-}
if [[ ${VOICE_REQUIRE_SIGNING:-0} == 1 && ( -z $signer || -z $release_key ) ]]; then
    echo 'A Linux release requires the package signing key and release verification key.' >&2
    exit 1
fi

work=$(mktemp -d "${TMPDIR:-/tmp}/voice-call-linux.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
# Signing runs with umask 077. The private work directory stays private,
# but files installed by root must be accessible to the desktop user.
umask 022
payload="$work/payload"
mkdir -p "$payload/usr/bin" "$payload/usr/lib/voice-call-mcp" "$payload/usr/lib/systemd/user" \
    "$payload/usr/share/applications" "$payload/usr/share/doc/voice-call-manager"

(
    cd "$root"
    GOCACHE="${GOCACHE:-$work/go-cache}" CGO_ENABLED=0 GOOS=linux GOARCH="$arch" go build -trimpath \
        -ldflags="-X main.releaseKey=$release_key -X main.managerVersion=$version" -o "$payload/usr/lib/voice-call-mcp/voice-call-manager" .
)
ln -s ../lib/voice-call-mcp/voice-call-manager "$payload/usr/bin/voice-call-manager"
install -m 755 "$root/native/linux/voice-call-mcp" "$payload/usr/bin/voice-call-mcp"
install -m 755 "$root/packaging/linux/package-lifecycle" "$payload/usr/lib/voice-call-mcp/package-lifecycle"
install -m 644 "$root/native/linux/voice-call-manager.service" "$payload/usr/lib/systemd/user/"
install -m 644 "$root/native/linux/voice-call-mcp.desktop" "$payload/usr/share/applications/"
install -m 644 "$root/../LICENSE" "$payload/usr/share/doc/voice-call-manager/"

mkdir -p "$work/rpm"/{BUILD,BUILDROOT,RPMS,SOURCES,SPECS,SRPMS}
tar -czf "$work/rpm/SOURCES/payload.tar.gz" -C "$payload" .
rpmbuild -bb --target "$rpm_arch" --define "_topdir $work/rpm" \
    --define "voice_version $core_version" --define "voice_release $rpm_release" "$root/packaging/linux/voice-call-manager.spec"
rpm="$work/rpm/RPMS/$rpm_arch/voice-call-manager-$core_version-$rpm_release.$rpm_arch.rpm"

mkdir "$payload/DEBIAN"
cat >"$payload/DEBIAN/control" <<EOF
Package: voice-call-manager
Version: $deb_version
Architecture: $arch
Maintainer: Voice Call MCP <voice-call-mcp@users.noreply.github.com>
Section: net
Priority: optional
Depends: ca-certificates, systemd
Recommends: zenity, jq, xdg-utils, pkexec | policykit-1
Description: native host manager for Voice Call MCP
 Install and manage the Voice Call MCP phone service and open its dashboard.
EOF
install -m 755 "$root/packaging/linux/prerm" "$root/packaging/linux/postinst" "$payload/DEBIAN/"
dpkg-deb --root-owner-group --build "$payload" "$work/$name.deb"

if [[ -n $signer ]]; then
    # Check both package signatures against this release key alone.
    gpg --batch --export "$signer" >"$work/public.gpg"
    gpg --batch --local-user "$signer" --armor --detach-sign --output "$work/$name.deb.asc" "$work/$name.deb"
    gpgv --keyring "$work/public.gpg" "$work/$name.deb.asc" "$work/$name.deb"
    rpmsign --define "__gpg $(command -v gpg)" --define "_gpg_name $signer" \
        --define "_gpg_path ${GNUPGHOME:-$HOME/.gnupg}" --addsign "$rpm"
    gpg --batch --armor --export "$signer" >"$work/public.asc"
    rpmkeys --dbpath "$work/rpmdb" --import "$work/public.asc"
    LC_ALL=C rpmkeys --dbpath "$work/rpmdb" --checksig --verbose "$rpm" |
        tee "$work/verification"
    grep -Eiq 'signature.*: OK' "$work/verification"
    mv "$work/$name.deb.asc" "$out/"
fi
mv "$rpm" "$out/$name.rpm"
mv "$work/$name.deb" "$out/"
printf '%s\n' "$out/$name.deb" "$out/$name.rpm"
