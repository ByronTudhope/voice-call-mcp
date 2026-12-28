# Native manager packaging

For setup and removal, see [Install Voice Call MCP](installation.md). For signing and publishing, see [Distribution](distribution.md).

## Manager updates

The manager verifies a signed release manifest and the selected package before opening the operating system’s update path. Manager upgrades preserve the installation and its startup settings. The call service and managed phone server have separate update paths.

On macOS, builds with Sparkle use a signed appcast containing only the package selected by the manager. A short-lived loopback handoff supplies the appcast and verified package to Sparkle during a user-requested update. Builds without that integration open the verified PKG in Apple Installer. Both routes use the same package scripts to restart the host manager after replacement. [Sparkle package updates](https://sparkle-project.org/documentation/package-updates/).

On Windows, the manager passes the verified MSI to Windows Installer. On Linux, the package manager applies the verified DEB or RPM with the host’s normal approval prompt. Signed APT and RPM repository metadata can also be built for distribution through your package infrastructure.

## Installer checks

The [Installers workflow](../.github/workflows/installers.yml) builds two development versions on disposable x64 runners. Each package is installed, upgraded and removed.

- Ubuntu signs the upgrade, APT and RPM indexes and release manifest with disposable keys. It checks Docker detection, the running systemd user service, startup registration and retained data.
- An isolated AlmaLinux container checks RPM transactions and runs the installed manager.
- Windows checks product versions in both executables, the unsigned per-user MSI, Start menu shortcut, startup registration and retained data. Repair must restore a missing tray executable.

These checks run on pull requests that change the manager or installer checks. Release signing and calls through Windows Podman require separate validation.

## Build the native packages

These commands run from the project checkout and leave artifacts in the requested directory. They do not install the application.

```sh
manager/packaging/build-macos.sh 0.0.0-dev.1 arm64 /path/to/output
manager/packaging/build-linux.sh 0.0.0-dev.1 amd64 /path/to/output
```

```powershell
pwsh -File manager/packaging/build-windows.ps1 -Version 0.0.0-dev.1 -Arch amd64 -OutputDir C:\path\to\output
```

Build on the respective OS with the Go version specified by `manager/go.mod`. macOS needs the Swift toolchain and Apple packaging tools. Windows needs PowerShell 7, WiX 6, the .NET Framework compiler and Go. The build uses a pinned go-winres tool for Windows metadata. Local SignTool signing also needs the Windows SDK. Linux needs `dpkg-deb` and `rpmbuild`. The artifact filenames use `voice-call-manager_VERSION_OS_ARCH` and the native extension. Go architecture names are `arm64` and `amd64`.

Local macOS builds use ad-hoc app signing. Release builds set `VOICE_REQUIRE_SIGNING=1` and pass the public verification key through `VOICE_RELEASE_KEY`. Apple release builds also supply `MACOS_APPLICATION_IDENTITY`, `MACOS_INSTALLER_IDENTITY` and `MACOS_NOTARY_PROFILE`. Windows releases stage the MSI for [SignPath](distribution.md#windows). Local SignTool builds can select a certificate using `WINDOWS_SIGNING_THUMBPRINT`. Linux release builds use `LINUX_SIGNING_KEY` in the configured GnuPG keyring. [Apple notarization](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution). [WiX build options](https://docs.firegiant.com/wix/tools/wixexe/).

The optional macOS Sparkle build uses the pinned official `SPARKLE_FRAMEWORK_PATH`, a distinct `SPARKLE_PUBLIC_ED_KEY` and `SPARKLE_PRIVATE_ED_KEY`, and the release’s `VOICE_RELEASE_REPOSITORY` and `VOICE_RELEASE_TAG`. It emits a signed `.pkg.sparkle.xml` sidecar for the release manifest. The standard macOS PKG fallback works without these inputs.

For Linux repository metadata, provide both package formats and set the signing key selector in the configured keyring.

```sh
manager/packaging/build-linux-repos.sh stable /path/to/packages /path/to/repositories
```

The output contains an APT `InRelease`, detached Debian repository signature, RPM architecture indexes with signed `repomd.xml`, and the public signing key. The workflow packages this output for distribution. Publishing and configuring a client’s repository remain separate operations.
