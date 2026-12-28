# Code signing policy

Download Voice Call MCP from [GitHub Releases](https://github.com/ByronTudhope/voice-call-mcp/releases). Check the release channel before installing. Development installers, including the Windows enrollment preview, can be unsigned.

## Who approves a release

[Byron Tudhope](https://github.com/ByronTudhope) is the maintainer, reviewer and release approver. External contributions require maintainer review. GitHub Actions builds the packages from a tested commit on `main` or `development`. Each signing environment requires maintainer approval. Pull requests use disposable test keys only.

## What gets signed

- **Windows** — For releases signed through the open-source program, free code signing is provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/). The maintainer must approve each signing request. The release checks the publisher and timestamp on the installer, manager and tray application. The enrollment preview carries no Foundation signature.
- **Linux** — The project signs RPMs and publishes detached signatures for DEBs. APT and RPM repository metadata are signed with the same project key.
- **macOS** — Public beta and stable builds require Apple Developer ID signatures and notarization.

The manager verifies the Ed25519 signature on the release manifest, then checks the selected download’s size and SHA-256 digest. The manifest also pins the application and Asterisk images by digest. See [manual verification](distribution.md#verify-downloaded-files).

Report an unexpected signature or a suspicious download through the [private reporting process](../SECURITY.md).

## Privacy

Live calls send audio and instructions to the selected voice provider. See [xAI’s privacy policy](https://x.ai/legal/privacy-policy). The phone service stores call history and transcripts on the host. Configured MCP clients and notification recipients may receive call details according to their permissions. See [data handling](security.md#data) and [retention and removal](installation.md).

Update checks and downloads contact [GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) and the configured container registries. Release signing uses build artifacts. It has no access to your phone installation or call history.
