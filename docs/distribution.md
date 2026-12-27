# Prebuilt distribution

Published releases provide a bridge image for Linux AMD64 and ARM64, plus native manager installers. A release identifies the bridge image by its multi-platform digest, the exact source commit, the manager version, and a separately versioned Asterisk image. The current supported Asterisk image is `andrius/asterisk:22.12.0_debian-trixie@sha256:ba91ad6ad67646e68c4d7b5557908e8dda5b81bd1da64f4f1f235077686d5f7f`. The bridge distribution contains its application, default prompts and phone templates. Asterisk runs separately. [Docker multi-platform builds](https://docs.docker.com/build/building/multi-platform/)

Build the managed bridge locally from the repository root.

```sh
docker build -f manager/release/Dockerfile -t voice-call-mcp:distribution .
```

The existing `docker build ./bridge` command remains available for development and the bridge mock suite. In the managed image, templates are at `/asterisk/templates` and the supplied prompts are at `/prompts`. The root build context excludes local data, generated phone configuration and installation credentials.

## Choose a release

| Channel | GitHub release tag | Intended use |
| --- | --- | --- |
| Stable | `vX.Y.Z` | Tested releases from `main` |
| Beta | `vX.Y.Z-beta.N` | Prereleases from `development` |
| Development | `vX.Y.Z-dev.N` | Selected development commits published as prereleases |

Choose the installer for your operating system and CPU architecture. macOS provides a DMG for a first install and a PKG for native upgrades. Debian-based systems use DEB, RPM-based systems use RPM, and Windows uses MSI. Stable and beta packages must pass their platform signing steps. The Debian signing step produces a detached DEB signature.

Each release includes `voice-call-manifest.json` and `voice-call-manifest.ed25519`. The second file contains a base64 Ed25519 signature over the exact bytes of the first. A trusted manager checks the signature against its configured public key, verifies the requested channel and version, and checks the selected package's signed byte count and SHA-256 before installing it. Bridge and Asterisk pulls use the image digests from that same manifest. GitHub provides release discovery and artifact hosting. [GitHub release assets](https://docs.github.com/en/rest/releases/assets)

The manifest also declares which SQLite versions the bridge can read and which it can update automatically. Check the installed schema and release version before applying an update. A manager on the stable channel only considers stable manifests.

On a fresh Apple silicon Mac, choosing **Install engine and continue** can open the official Homebrew package in macOS Installer. The manager verifies the release's package digest, checks Apple's notarization and the Homebrew signing identity, then waits for you to finish installation before continuing with Colima. If verification fails or the Mac needs a different Homebrew installation method, the manager opens Homebrew's release page so you can follow its instructions and retry. [Homebrew installation guide](https://docs.brew.sh/Installation), [Homebrew signing identity](https://github.com/orgs/Homebrew/discussions/5557), [Apple Gatekeeper](https://support.apple.com/en-us/102445)

## Verify downloaded files

Obtain the trusted release public key through your administrator or an existing trusted installation. To verify metadata and native package bytes with the repository's Go tool, put the two metadata files in one directory and the package files in another. Use the channel that was selected for the release.

```sh
cd manager
VOICE_RELEASE_KEY="<trusted-base64-public-key>" go run ./release/cmd/manifest verify \
  -channel stable -metadata /path/to/metadata -packages /path/to/packages
```

Omit `-packages` to verify the metadata alone. With `-packages`, the command checks every native file described by the manifest. For a single installer, the manager selects the matching OS, architecture and installer format and verifies that file.

## Publish a release

The **Docker image** workflow still supports manual bridge image builds, with a separate switch to push them to GHCR. Publishing a complete release requires selecting **Publish**, the channel and the plain bridge version without a leading `v`. The native manager version can be set independently. The workflow checks the selected commit's successful CI run, builds the platform packages and bridge image, signs and verifies the resulting metadata, and publishes the verified assets as one release. It creates a draft while uploading assets and publishes it after upload succeeds. [GitHub CLI release creation](https://cli.github.com/manual/gh_release_create)

Configure the publication environment with the following values.

| Location | Name | Value |
| --- | --- | --- |
| Repository variable | `VOICE_RELEASE_KEY` | Base64 Ed25519 public key embedded in the native manager builds |
| Repository secret | `VOICE_RELEASE_SIGNING_KEY` | Matching base64 Ed25519 seed or private key, available only to the manifest signing step |
| Repository variable | `LINUX_SIGNING_KEY` | Linux package signing key fingerprint |
| Repository secret | `LINUX_SIGNING_PRIVATE_KEY` | Base64 GPG private key export for noninteractive Linux package signing, protected by GitHub Secrets |
| Repository variables | `MACOS_APPLICATION_IDENTITY`, `MACOS_INSTALLER_IDENTITY` | Developer ID Application and Developer ID Installer identities |
| Repository secrets | `MACOS_SIGNING_P12`, `MACOS_SIGNING_PASSWORD` | Base64 identity archive containing the two Developer ID private keys, and its password |
| Repository variables | `MACOS_NOTARY_KEY_ID`, `MACOS_NOTARY_ISSUER` | App Store Connect team API key identifier and issuer ID |
| Repository secret | `MACOS_NOTARY_KEY` | Base64 notarization API `.p8` key |
| Optional repository variable | `SPARKLE_PUBLIC_ED_KEY` | Base64 Sparkle public key embedded in the macOS app |
| Optional repository secret | `SPARKLE_PRIVATE_ED_KEY` | Base64 Sparkle Ed25519 seed or private key, separate from the release manifest signing key |
| Repository secrets | `WINDOWS_SIGNING_PFX`, `WINDOWS_SIGNING_PASSWORD` | Base64 Windows code-signing identity archive and its password |
| Optional repository variable | `WINDOWS_TIMESTAMP_URL` | HTTPS RFC 3161 timestamp service |

The Linux package runner imports its key into a temporary GPG home. The macOS runner imports the Developer ID identities and stores notarization credentials in a temporary keychain. The Windows runner imports its signing identity into the current user's certificate store for packaging and removes it afterward. Platform signing credentials are only supplied to stable and beta package jobs. Development releases still require signed metadata.

Stable and beta releases also include a `voice-call-linux-<channel>.tar.gz` archive with both architectures, signed APT release metadata, and signed RPM repository metadata. The archive contains the packages, indexes and public signing key ready for the operator's package repository. The workflow verifies the repository signatures before publishing the GitHub release.

Set both Sparkle keys to enable the macOS update handoff on stable and beta. The workflow verifies the pinned Sparkle 2.11.1 framework archive digest and embeds one signed appcast per macOS PKG in the signed release manifest. The manager verifies the release and selected package before handing them to the app. Hosts can use the signed PKG directly when Sparkle is unavailable. [Sparkle framework checksum](https://github.com/sparkle-project/Sparkle/blob/2.11.1/Package.swift), [Sparkle publishing guide](https://sparkle-project.org/documentation/publishing/)

See [Native manager packaging](native.md) for the platform build commands and signing inputs.
