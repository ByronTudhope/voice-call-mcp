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

Choose the installer for your operating system and CPU architecture. macOS provides a DMG for a first install and a PKG for native upgrades. Debian-based systems use DEB, RPM-based systems use RPM, and Windows uses MSI. See the [signing policy](code-signing.md) and check the release notes for unsigned beta installers. The Debian signing step produces a detached DEB signature.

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

### Beta installer exceptions

On `development`, select `beta` and enter a version such as `0.2.0-beta.2`. Leave the manager version blank to match. Both exceptions default to off.

- `unsigned_windows_beta` skips SignPath for both Windows architectures.
- `unsigned_macos_beta` skips Developer ID signing, notarization and Sparkle for both Mac architectures.

Only beta accepts these switches. The workflow adds a warning for each exception. Linux packages, repository metadata and the release manifest still require signatures. Missing credentials or a failed signing step stop a requested signed build.

## First-time signing setup

See the [code signing policy](code-signing.md). In GitHub, restrict each signing environment below to the two branches `main` and `development`. Require review by the repository owner, allow that reviewer to approve their own run and disable administrator bypass. The `unsigned-build` environment needs no credentials.

### Release manifest and Linux

Run `node scripts/setup-signing.mjs --check` on the maintainer’s Mac with Node 24, the authenticated GitHub CLI and GnuPG available either on the Mac or in its running Colima VM. This checks protection rules and exercises disposable key generation. It saves no credentials.

For first use, run `node scripts/setup-signing.mjs --setup` from a trusted checkout. The tool refuses to replace an existing signing configuration.

1. Confirm [iCloud Passwords & Keychain sync](https://support.apple.com/en-us/109016) on the Mac and a second trusted device. Type `CREATE` to generate the keys.
2. In Apple Passwords, choose **File → Import Passwords from File** and import the CSV selected in Finder. Keep the file in place for the setup tool to remove. It contains unencrypted credentials.
3. Check **Voice Call MCP - Linux signing** and **Voice Call MCP - Release manifest** on the second device. Match both usernames to the ones shown by the tool. Type `SYNCED` only after both appear. This is a manual check. The tool removes the CSV before upload, on cancellation or after a ten-minute timeout.
4. Verify the public key and fingerprint printed by the tool against the notes in Passwords. Publish those public values with the first distribution.

The Linux entry holds a base64 OpenPGP secret export, including the certification key. Only the two-year RSA signing subkey goes to GitHub. Renew it with the same primary key before expiry. The manifest entry holds the base64 Ed25519 seed. Keep both entries private. If setup is interrupted after import, use the saved originals to complete missing settings. Generating replacements would break trust for existing installations.

### Windows

The [SignPath Foundation program](https://signpath.org/terms) requires an existing Windows release. Use the URL of an existing beta with an unsigned Windows MSI if available. Otherwise, after the release public key is configured, run **Installers** on `development` with a development version in **windows_preview**. The job produces an unsigned x64 MSI for review. It does not publish. After maintainer approval, attach it to a clearly labeled development prerelease with a link to the [code signing policy](code-signing.md).

[Apply to SignPath](https://signpath.org/apply) with the release URL. Once accepted, connect the [GitHub integration](https://docs.signpath.io/trusted-build-systems/github) to this repository. Import [the artifact configuration](../manager/packaging/windows/signpath.xml) and grant the submitter token access only to the project’s signing policy. Configure manual approval. The job submits a ZIP containing one MSI, requests signatures on both embedded executables and the MSI, then verifies all three signatures and timestamps. Only the verified MSI enters the release.

### macOS

Create [Developer ID Application and Installer identities](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/) and a team [App Store Connect API key](https://developer.apple.com/help/app-store-connect/get-started/app-store-connect-api/) for notarization. The runner uses a temporary keychain and removes it after packaging.

### GitHub settings

| Scope | Name | Value |
| --- | --- | --- |
| Repository variable | `VOICE_RELEASE_KEY` | Base64 Ed25519 public key embedded in manager builds |
| `signing-manifest` secret | `VOICE_RELEASE_SIGNING_KEY` | Matching base64 Ed25519 seed |
| Repository variable | `LINUX_SIGNING_KEY` | OpenPGP primary key fingerprint |
| `signing-linux` secret | `LINUX_SIGNING_PRIVATE_KEY` | Base64 signing subkey export |
| `signing-windows` variables | `SIGNPATH_ORGANIZATION_ID`, `SIGNPATH_PROJECT_SLUG`, `SIGNPATH_SIGNING_POLICY_SLUG`, `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG` | SignPath project settings |
| `signing-windows` secret | `SIGNPATH_API_TOKEN` | SignPath submitter token |
| `signing-macos` variables | `MACOS_APPLICATION_IDENTITY`, `MACOS_INSTALLER_IDENTITY` | Developer ID signing identities |
| `signing-macos` secrets | `MACOS_SIGNING_P12`, `MACOS_SIGNING_PASSWORD` | Base64 password-protected archive containing both private identities and its password |
| `signing-macos` variables | `MACOS_NOTARY_KEY_ID`, `MACOS_NOTARY_ISSUER` | Team API key identifier and issuer ID |
| `signing-macos` secret | `MACOS_NOTARY_KEY` | Base64 notarization API `.p8` key |
| Optional repository variable | `SPARKLE_PUBLIC_ED_KEY` | Base64 Sparkle public key embedded in the macOS app |
| Optional `signing-macos` secret | `SPARKLE_PRIVATE_ED_KEY` | Base64 Sparkle seed or private key, separate from the release manifest key |

The Linux runner imports the signing subkey into a temporary GnuPG home. Stable and beta builds use separate platform environments. Development releases still require signed metadata.

Stable and beta releases also include a `voice-call-linux-<channel>.tar.gz` archive with both architectures, signed APT release metadata, and signed RPM repository metadata. The archive contains the packages, indexes and public signing key ready for the operator's package repository. The workflow verifies the repository signatures before publishing the GitHub release.

Set both Sparkle keys to enable the macOS update handoff on signed macOS stable and beta builds. The workflow verifies the pinned Sparkle 2.11.1 framework archive digest and embeds one signed appcast per macOS PKG in the signed release manifest. The manager verifies the release and selected package before handing them to the app. Hosts can use the signed PKG directly when Sparkle is unavailable. [Sparkle framework checksum](https://github.com/sparkle-project/Sparkle/blob/2.11.1/Package.swift), [Sparkle publishing guide](https://sparkle-project.org/documentation/publishing/)

See [Native manager packaging](native.md) for the platform build commands and signing inputs.
