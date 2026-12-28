#!/bin/bash
set -euo pipefail

usage() { echo 'Usage: build-linux-repos.sh {stable|beta|development} PACKAGES_DIR OUTPUT_DIR' >&2; exit 2; }
[[ $# == 3 ]] || usage
channel=$1
case $channel in stable|beta|development) ;; *) usage;; esac
packages=$(cd "$2" && pwd -P)
mkdir -p "$3"
out=$(cd "$3" && pwd -P)
[[ -n ${LINUX_SIGNING_KEY:-} ]] || { echo 'Set LINUX_SIGNING_KEY to the release signing key selector.' >&2; exit 1; }
[[ ! -e "$out/$channel" ]] || { echo 'Choose an output directory without this channel.' >&2; exit 1; }

work=$(mktemp -d "$out/.voice-call-linux-repo.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
repo="$work/$channel"
apt="$repo/apt"
rpm="$repo/rpm"
pool="$apt/pool/main/v/voice-call-manager"
mkdir -p "$pool" "$rpm"

archs=()
rpm_archs=()
shopt -s nullglob
for file in "$packages"/voice-call-manager_*_linux_*.*; do
    name=${file##*/}
    [[ $name =~ ^voice-call-manager_([0-9]+\.[0-9]+\.[0-9]+(-(beta|dev)\.[0-9]+)?)_linux_(amd64|arm64)\.(deb|rpm)$ ]] || continue
    arch=${BASH_REMATCH[4]}
    format=${BASH_REMATCH[5]}
    [[ -f $file && ! -L $file ]] || { echo 'Package inputs must be regular files.' >&2; exit 1; }
    if [[ $format == deb ]]; then
        [[ $(dpkg-deb -f "$file" Package) == voice-call-manager && $(dpkg-deb -f "$file" Architecture) == "$arch" ]]
        cp "$file" "$pool/"
        index="$apt/dists/$channel/main/binary-$arch"
        if [[ ! -d $index ]]; then mkdir -p "$index"; archs+=("$arch"); fi
    else
        case $arch in amd64) rpm_arch=x86_64;; arm64) rpm_arch=aarch64;; esac
        [[ $(rpm -qp --queryformat '%{NAME} %{ARCH}' "$file") == "voice-call-manager $rpm_arch" ]]
        if [[ ! -d "$rpm/$rpm_arch" ]]; then mkdir -p "$rpm/$rpm_arch"; rpm_archs+=("$rpm_arch"); fi
        cp "$file" "$rpm/$rpm_arch/"
    fi
done
if [[ ${#archs[@]} == 0 || ${#rpm_archs[@]} == 0 ]]; then
    echo 'Provide at least one DEB and one RPM for this repository snapshot.' >&2; exit 1
fi

gpg --batch --export "$LINUX_SIGNING_KEY" >"$apt/voice-call-mcp.gpg"
gpg --batch --armor --export "$LINUX_SIGNING_KEY" >"$repo/voice-call-mcp.asc"
[[ -s "$apt/voice-call-mcp.gpg" && -s "$repo/voice-call-mcp.asc" ]]
for arch in "${archs[@]}"; do
    destination="$apt/dists/$channel/main/binary-$arch/Packages"
    (cd "$apt" && apt-ftparchive -a "$arch" packages pool) >"$destination"
    [[ -s $destination ]]
    gzip -n -c "$destination" >"$destination.gz"
done

release="$apt/dists/$channel/Release"
(cd "$apt" && apt-ftparchive \
    -o APT::FTPArchive::Release::Origin='Voice Call MCP' \
    -o APT::FTPArchive::Release::Label='Voice Call MCP' \
    -o "APT::FTPArchive::Release::Suite=$channel" -o "APT::FTPArchive::Release::Codename=$channel" \
    -o "APT::FTPArchive::Release::Architectures=${archs[*]}" -o APT::FTPArchive::Release::Components=main \
    release "dists/$channel") >"$work/Release"
mv "$work/Release" "$release"
gpg --batch --local-user "$LINUX_SIGNING_KEY" --clearsign --output "${release%/Release}/InRelease" "$release"
gpg --batch --local-user "$LINUX_SIGNING_KEY" --armor --detach-sign --output "$release.gpg" "$release"
for arch in "${rpm_archs[@]}"; do
    createrepo_c --checksum sha256 "$rpm/$arch"
    metadata="$rpm/$arch/repodata/repomd.xml"
    gpg --batch --local-user "$LINUX_SIGNING_KEY" --armor --detach-sign --output "$metadata.asc" "$metadata"
done

mv "$repo" "$out/"
printf '%s\n' "$out/$channel"
