# Code signing policy

Download Voice Call MCP from [GitHub Releases](https://github.com/ByronTudhope/voice-call-mcp/releases). Check the release channel before installing. Stable releases require platform signatures on every installer. Beta releases require signed Linux packages. Windows and macOS beta installers also require signing by default. A maintainer can opt out for either platform before a beta build. The release notes identify each exception. A signing failure stops the release.

Development installers, including the Windows enrollment preview, can be unsigned. Every managed release requires a signed manifest.

## Who approves a release

[Byron Tudhope](https://github.com/ByronTudhope) is the maintainer, reviewer and release approver. External contributions require maintainer review. GitHub Actions builds the packages from a tested commit on `main` or `development`. Each signing environment requires maintainer approval. Pull requests use disposable test keys only.

## What gets signed

- **Windows** — For releases signed through the open-source program, free code signing is provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/). The maintainer must approve each signing request. The release checks the publisher and timestamp on the installer, manager and tray application. The enrollment preview carries no Foundation signature.
- **Linux** — For stable and beta releases, the project signs RPMs and publishes detached signatures for DEBs. APT and RPM repository metadata are signed with the same project key.
- **macOS** — Signed builds use Apple Developer ID signatures and notarization. An unsigned macOS beta has neither.

The manager verifies the Ed25519 signature on the release manifest, then checks the selected download’s size and SHA-256 digest. The manifest also pins the application and Asterisk images by digest. See [manual verification](distribution.md#verify-downloaded-files).

## Public verification keys

Starting with `v0.2.0-beta.1`, use these values from a trusted checkout to [verify downloads](distribution.md#verify-downloaded-files). Compare the Linux fingerprint with the primary key in the repository archive before importing it.

| Purpose | Public value |
| --- | --- |
| Release manifest (Ed25519, base64) | `sTn7fLZGDeN3Va3CSGglHd79BW3Ygwj6bcyAwX6FFjM=` |
| Linux packages and repositories (OpenPGP primary fingerprint) | `05C97FCED43BCFE172487B7C48195DD68FEA23D8` |

Report an unexpected signature or a suspicious download through the [private reporting process](../SECURITY.md).

## Privacy

Live calls send audio and instructions to the selected voice provider. See [xAI’s privacy policy](https://x.ai/legal/privacy-policy). The phone service stores call history and transcripts on the host. Configured MCP clients and notification recipients may receive call details according to their permissions. See [data handling](security.md#data) and [retention and removal](installation.md).

Update checks and downloads contact [GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) and the configured container registries. Release signing uses build artifacts. It has no access to your phone installation or call history.
