# Install Voice Call MCP

## Download

[Code signing policy](code-signing.md) · [Verify a download](distribution.md#verify-downloaded-files)

Check the release notes before opening an installer. Windows SmartScreen may warn about an unknown publisher for an unsigned beta. Gatekeeper may block a macOS beta without Developer ID signing and notarization. [Verify the download](distribution.md#verify-downloaded-files) with a trusted release key. If you cannot verify it or your system requires a signed installer, wait for a signed build.

Choose a release with native installers on [GitHub Releases](https://github.com/ByronTudhope/voice-call-mcp/releases). The source archives on older releases do not include the installer. The package name starts with `voice-call-manager`. Choose `arm64` for Apple silicon and other Arm computers, or `amd64` for Intel and AMD computers.

| Computer | Download | Open |
| --- | --- | --- |
| macOS | `macos` disk image (.dmg), labelled `darwin` in v0.2.0-beta.1 | Drag Voice Call MCP to Applications and open it there. |
| Windows | `windows` installer (.msi) | Run the installer and open Voice Call MCP. |
| Linux | `linux` package (.deb or .rpm) | Install the package for your distribution and open Voice Call MCP. |

## First run

Open the app under the account that runs your container engine. Setup checks for a running local engine, including Colima on Mac. If it is stopped, choose **Start engine and continue**. If no engine is installed, setup offers Colima with the Docker command line tools on Mac or Podman on Windows and Linux. Approve any system installer it opens. Docker Desktop is optional.

Fresh installations default to the channel of the downloaded manager on macOS, Windows and Linux. You can change the selection before installing or pass `--channel` on the command line. Reinstalling with retained data keeps the saved channel. With v0.2.0-beta.1, select **Beta** manually.

On macOS, setup checks hardware virtualisation before installing or starting Colima. If you’re using a VM, its host must provide nested virtualisation. Run `sysctl kern.hv_support` to check whether macOS reports support (`1`) or no support (`0`).

On Windows, Podman needs hardware virtualisation and WSL 2 or Hyper-V. A Windows VM needs nested virtualisation. If WinGet is missing or fails, choose **Download Podman manually** or use the [official Podman Windows MSI](https://github.com/containers/podman/releases/latest) for your processor. Run the installer, then quit the tray app and reopen Voice Call MCP so it can find Podman.

Choose **Install Voice Call MCP**. Setup downloads the application, prepares private storage and opens the dashboard. Choose a password. To reopen the dashboard, use **Open dashboard** in the host app. On macOS and Windows, the **Start at login** choice takes effect after setup succeeds. You can change it later in the menu. Quitting the menu bar or tray app leaves the background manager running so calls can continue. Choose **Stop** to stop the phone service.

The setup link stays valid until you set the first password. After that, opening it takes you to sign-in.

Installing again on the same account detects retained data and reuses the previous login. For a different computer, choose **Restore existing data** during setup and select your encrypted export. For a previous checkout, stop the source first, then select the checkout or its data folder. That import copies phone and voice credentials, contacts, instructions and call records. Set a new dashboard password and issue new MCP client tokens after importing a checkout. The source stays intact.

## Set up the phones

Open **Settings → Phone server/PBX**.

- **Create phone server** downloads a separate Asterisk 22 container. Choose the address that your phones can reach. Wait for the configuration and audio checks to finish.
- **Connect existing phone server** uses the control and media credentials for your own Asterisk server. See [existing server networking](asterisk.md#connect-existing-asterisk). You continue to manage that server.

Add an **Extension** for each phone or softphone and a **Gateway** for each outside line. Open **Phone server/PBX**, review the changes and select **Apply configuration**. Enter the device setup values on the corresponding phone or gateway. External calling requires explicit permission.

The managed phone server uses SIP on 5060 and 5070 and UDP audio on 10000–10099. The manager binds these on the chosen device address. Use **Test internal audio** to check the link between the server and the application. When moving to a new network, select an address on that network and apply the change.

## Updates and repair

Use **Settings → Software updates → Check for updates** to see the installed and available versions. **Update all** checks compatibility and waits for an idle phone system. Finish any native package approval in the operating system. The manager resumes the remaining updates after restarting.

Automatic updates are off initially. When enabled, they use the hours shown in the dashboard in the configured time zone. An active call postpones the change. If an application update fails its checks, the manager attempts to restore the previous version. If the dashboard is unavailable, open the host app, check the engine and choose **Repair**. **Logs** shows installation diagnostics.

## Storage and removal

Open **Settings → Storage** to review disk usage. The image figures exclude shared layers. Log sizes count retained messages before compression. Call history is included in the data figure. **Review cleanup** keeps previous images unless you select their removal. Change how long to keep calls separately under **Data retention**.

**Export data** in the host app writes a passphrase-protected archive. Calls must have ended. The app stops briefly while creating the export. It includes settings, contacts, instructions, credentials, call history and managed phone server data. Container images, the engine and external servers stay outside the archive. Keep the passphrase separately. You will need it to restore.

To remove just the managed phone server, use **Settings → Phone server/PBX → Server controls → Remove phone server**. To remove the whole installation, use **Settings → Storage → Uninstall** or the host app. Confirm in the native window. Personal data is retained unless you explicitly choose to erase it. If the engine is offline, start the original engine and retry removal. Your engine, other projects, imported source and exported files remain in place.

| System | Private installation folder |
| --- | --- |
| Mac | `~/Library/Application Support/Voice Call MCP` |
| Windows | `%AppData%\Voice Call MCP` |
| Linux | `$XDG_CONFIG_HOME/Voice Call MCP` or `~/.config/Voice Call MCP` |

The dashboard can stay closed while calls run. **Stop** in the host app pauses the application and its managed phone server until you choose **Start**.

## Headless Linux

With a running local engine, run `voice-call-manager install` as the account that owns the installation.
Use `voice-call-manager install --channel beta` for a beta release or `--channel development` for a development build. The command prints the dashboard address. Start the host manager with
`systemctl --user enable --now voice-call-manager.service`. To choose the first password without a graphical session, run these commands in Bash.

```bash
read -rs -p "First dashboard password (12 or more characters) " password
printf '\n'
printf '%s\n' "$password" | voice-call-manager setup-password
unset password
```

Forward the dashboard port over SSH and open the printed address in your browser. The setup command only works before the first password has been set.
