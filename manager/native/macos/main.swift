import AppKit
import SwiftUI

private let product = "Voice Call MCP"

struct ManagerView: View {
    @ObservedObject var model: ManagerModel
    let remove: () -> Void
    let export: () -> Void
    let chooseImport: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 22) {
            HStack(spacing: 14) {
                Image(systemName: "phone.fill")
                    .font(.system(size: 24, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 52, height: 52)
                    .background(.indigo, in: RoundedRectangle(cornerRadius: 14))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(product).font(.title2.weight(.semibold))
                    Text(model.status?.headline ?? "Checking installation…")
                        .foregroundStyle(.secondary)
                }
                Spacer()
                if let version = model.status?.version, !version.isEmpty {
                    Text(version).font(.caption.monospaced()).foregroundStyle(.secondary)
                }
            }

            if !model.inApplications {
                GroupBox {
                    Text("Move Voice Call MCP to Applications, then open it from there to continue setup.")
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(5)
                }
            } else if let status = model.status {
                if status.installed { installed(status) } else { setup(status) }
            } else if model.error == nil {
                ProgressView("Checking for a container engine…")
                    .controlSize(.small)
            }

            notice
        }
        .padding(26)
        .frame(minWidth: 460)
    }

    @ViewBuilder private func setup(_ status: InstallationStatus) -> some View {
        GroupBox {
            VStack(alignment: .leading, spacing: 5) {
                Label(status.engineName, systemImage: "shippingbox").font(.headline)
                Text(engineMessage(status)).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(5)
        }

        DisclosureGroup("Release channel") {
            Picker("Channel", selection: $model.channel) {
                Text("Stable").tag("stable")
                Text("Beta").tag("beta")
                Text("Development").tag("development")
            }
            .padding(.top, 8)
        }
        .disabled(model.busy != nil || status.retained == true)

        DisclosureGroup("Restore existing data") {
            HStack {
                if let source = model.importSource {
                    Text(source.lastPathComponent).truncationMode(.middle).lineLimit(1)
                    Button("Clear") { model.setImport(nil) }.buttonStyle(.borderless)
                }
                Spacer()
                Button("Choose source…", action: chooseImport)
            }
            .padding(.top, 8)
            if let checkout = status.checkout, model.importSource == nil {
                Button("Use detected checkout") { model.setImport(URL(fileURLWithPath: checkout, isDirectory: true)) }
                    .help(checkout)
            }
        }
        .disabled(model.busy != nil)

        if status.retained == true, let retained = status.dataPath {
            VStack(alignment: .leading, spacing: 3) {
                Text("Previous installation data is available.")
                Text(retained).font(.caption.monospaced()).textSelection(.enabled)
            }
            .foregroundStyle(.secondary)
        }

        Toggle("Start at login once setup is complete", isOn: $model.enableLoginAfterSetup).disabled(model.busy != nil)

        HStack {
            if model.canCancel { Button("Cancel setup", action: model.cancelInstall) }
            Spacer()
            if status.engineState == "unavailable" {
                Button("Check again", action: model.refresh).disabled(model.busy != nil)
            } else {
                Button(setupButton(status), action: model.install)
                    .buttonStyle(.borderedProminent)
                    .keyboardShortcut(.defaultAction)
                    .disabled(model.busy != nil)
            }
        }
    }

    private func engineMessage(_ status: InstallationStatus) -> String {
        switch status.engineState {
        case "ready": return "A compatible engine is ready."
        case "stopped": return "Start the engine to continue."
        case "missing": return "Setup will install Colima and the Docker CLI using Homebrew."
        default: return status.message.isEmpty ? "Open your container engine, then check again." : status.message
        }
    }

    private func setupButton(_ status: InstallationStatus) -> String {
        switch status.engineState {
        case "missing": return "Install Colima and continue"
        case "stopped": return "Start engine and continue"
        default: return "Install Voice Call MCP"
        }
    }

    @ViewBuilder private func installed(_ status: InstallationStatus) -> some View {
        if !status.message.isEmpty {
            Text(status.message).fixedSize(horizontal: false, vertical: true)
        }
        if status.running && !status.dashboard.isEmpty {
            Text(status.dashboard).font(.callout.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
        }
        HStack {
            if status.running {
                Button("Open dashboard", action: model.openDashboard)
                    .buttonStyle(.borderedProminent)
                    .keyboardShortcut(.defaultAction)
                Button("Restart", action: model.restart)
                Button("Stop", action: model.stop)
            } else {
                Button(status.engineState == "stopped" ? "Start engine and service" : "Start", action: model.start)
                    .buttonStyle(.borderedProminent)
                Button("Repair", action: model.repair)
            }
            Spacer()
            Button("Logs", action: model.logs)
        }
        .disabled(model.busy != nil)

        Divider()
        HStack {
            Toggle("Start at login", isOn: Binding(get: { status.startup }, set: model.setStartup))
            Spacer()
            if status.updateAvailable { Button("Install update", action: model.update) }
            else { Button("Check for updates", action: model.checkUpdates) }
        }
        .disabled(model.busy != nil)

        HStack {
            Button("Export data…", action: export)
            Spacer()
            Button("Uninstall…", action: remove)
        }
        .disabled(model.busy != nil)
    }

    @ViewBuilder private var notice: some View {
        if let busy = model.busy {
            HStack(spacing: 10) {
                ProgressView().controlSize(.small)
                Text(busy).foregroundStyle(.secondary)
            }
            .accessibilityElement(children: .combine)
        } else if let error = model.error {
            HStack(alignment: .top) {
                Label(error, systemImage: "exclamationmark.circle").foregroundStyle(.red)
                Spacer()
                Button("Check again", action: model.refresh)
            }
        } else if let announcement = model.announcement {
            VStack(alignment: .leading, spacing: 3) {
                Text(announcement)
                if let path = model.exportedPath {
                    Text(path).font(.caption.monospaced()).textSelection(.enabled)
                }
            }
            .foregroundStyle(.secondary)
        }
    }
}

@MainActor final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private let model = ManagerModel()
    private var item: NSStatusItem?
    private var window: NSWindow?
    private var logWindow: NSWindow?
    private var timer: Timer?
    #if SPARKLE_ENABLED
    private var sparkleHandoff: SparkleHandoff?
    #endif

    func applicationDidFinishLaunching(_ notification: Notification) {
        let args = ProcessInfo.processInfo.arguments
        if let handoff = args.firstIndex(of: "--sparkle-handoff") {
            #if SPARKLE_ENABLED
            if args.count == handoff + 3,
               let updater = SparkleHandoff(localAddress: args[handoff+1], packageAddress: args[handoff+2]) {
                sparkleHandoff = updater
                NSApp.activate(ignoringOtherApps: true)
                updater.start()
                return
            }
            #endif
            NSApp.terminate(nil)
            return
        }
        let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        statusItem.button?.image = NSImage(systemSymbolName: "phone.fill", accessibilityDescription: product)
        statusItem.button?.image?.isTemplate = true
        statusItem.button?.toolTip = product
        statusItem.button?.setAccessibilityLabel(product)
        let menu = NSMenu()
        menu.delegate = self
        statusItem.menu = menu
        item = statusItem

        model.controlsChanged = { [weak self] in self?.refreshTooltip() }
        model.showLogs = { [weak self] text in self?.presentLogs(text) }
        model.removed = { [weak self] status in self?.confirmRemovalResult(status) }
        model.startDaemon()
        model.refresh()
        timer = Timer.scheduledTimer(withTimeInterval: 10, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.model.refresh() }
        }
        if args.contains("--uninstall") { presentRemoval() }
        else if !args.contains("--login") && !args.contains("--updated") { present() }
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        if urls.contains(where: { $0.scheme == "voicecallmcp" && $0.host == "uninstall" }) { presentRemoval() }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        present()
        model.refresh()
        return false
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if model.busy != nil {
            present()
            return .terminateCancel
        }
        return .terminateNow
    }

    private func refreshTooltip() {
        item?.button?.toolTip = product + " · " + (model.status?.headline ?? "Checking")
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        let installed = model.status?.installed == true
        let running = model.status?.running == true
        let ready = model.inApplications && model.busy == nil
        add(menu, model.status?.headline ?? "Checking installation…", nil)
        add(menu, installed ? "Show controls…" : "Open setup…", #selector(present))
        if installed {
            menu.addItem(.separator())
            add(menu, "Open dashboard", #selector(openDashboard), enabled: ready && running)
            add(menu, model.status?.engineState == "stopped" ? "Start engine and service" : "Start", #selector(start), enabled: ready && !running)
            add(menu, "Stop", #selector(stop), enabled: ready && running)
            add(menu, "Restart", #selector(restart), enabled: ready && running)
            add(menu, "Repair…", #selector(repair), enabled: ready)
            add(menu, "Show logs…", #selector(logs), enabled: ready)
            menu.addItem(.separator())
            let startup = add(menu, "Start at login", #selector(toggleStartup), enabled: ready)
            startup.state = model.status?.startup == true ? .on : .off
            add(menu, "Check for updates…", #selector(checkUpdates), enabled: ready)
            if model.status?.updateAvailable == true { add(menu, "Install update…", #selector(update), enabled: ready) }
            add(menu, "Uninstall…", #selector(presentRemoval), enabled: ready)
        }
        menu.addItem(.separator())
        add(menu, "Quit menu bar app (keep manager running)", #selector(quit), enabled: ready || !model.inApplications)
    }

    @discardableResult private func add(_ menu: NSMenu, _ title: String, _ action: Selector?, enabled: Bool = true) -> NSMenuItem {
        menu.autoenablesItems = false
        let entry = NSMenuItem(title: title, action: action, keyEquivalent: "")
        entry.target = self
        entry.isEnabled = action != nil && enabled
        menu.addItem(entry)
        return entry
    }

    @objc private func present() {
        if window == nil {
            let content = NSHostingController(rootView: ManagerView(model: model, remove: presentRemoval, export: exportData,
                                                                    chooseImport: chooseImport))
            let main = NSWindow(contentViewController: content)
            main.title = product
            main.styleMask = [.titled, .closable, .miniaturizable]
            main.isReleasedWhenClosed = false
            main.center()
            window = main
        }
        NSApp.activate(ignoringOtherApps: true)
        window?.makeKeyAndOrderFront(nil)
    }

    private func presentLogs(_ text: String) {
        let content = NSHostingController(rootView: ScrollView {
            Text(text).font(.system(.callout, design: .monospaced)).textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading).padding(16)
        }.frame(minWidth: 570, minHeight: 300))
        let logs = NSWindow(contentViewController: content)
        logs.title = "Voice Call MCP diagnostics"
        logs.isReleasedWhenClosed = false
        logs.center()
        logWindow = logs
        NSApp.activate(ignoringOtherApps: true)
        logs.makeKeyAndOrderFront(nil)
    }

    @objc private func presentRemoval() {
        present()
        guard model.inApplications, model.busy == nil, let window, window.attachedSheet == nil else { return }
        let alert = NSAlert()
        alert.messageText = "Uninstall Voice Call MCP?"
        alert.informativeText = "The phone service and menu app will be removed. Keep your saved data for reinstall, or choose to delete it."
        alert.alertStyle = .warning
        let purge = NSButton(checkboxWithTitle: "Permanently delete stored data", target: nil, action: nil)
        purge.sizeToFit()
        alert.accessoryView = purge
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: "Uninstall")
        alert.beginSheetModal(for: window) { result in
            guard result == .alertSecondButtonReturn else { return }
            self.model.uninstall(purge: purge.state == .on)
        }
    }

    private func confirmRemovalResult(_ status: InstallationStatus?) {
        let alert = NSAlert()
        alert.messageText = "Voice Call MCP was removed."
        if status?.retained == true, let dataPath = status?.dataPath {
            alert.informativeText = "Your data stays available for reinstall at \(dataPath)."
        } else if let message = status?.message, !message.isEmpty {
            alert.informativeText = message
        }
        alert.addButton(withTitle: "Done")
        alert.runModal()
        NSApp.terminate(nil)
    }

    private func exportData() {
        guard let window, window.attachedSheet == nil else { return }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = "Voice Call MCP data.tar.age"
        panel.canCreateDirectories = true
        panel.beginSheetModal(for: window) { result in
            guard result == .OK, let url = panel.url else { return }
            self.askPassphrase("Encrypt your export", confirm: true) { passphrase in
                self.model.exportData(to: url, passphrase: passphrase)
            }
        }
    }

    private func chooseImport() {
        guard let window, window.attachedSheet == nil else { return }
        let panel = NSOpenPanel()
        panel.title = "Choose a stopped installation or encrypted export"
        panel.canChooseFiles = true
        panel.canChooseDirectories = true
        panel.beginSheetModal(for: window) { result in
            guard result == .OK, let url = panel.url,
                  let folder = try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory else { return }
            if folder && self.looksLikeInstallation(url) { self.model.setImport(url) }
            else if url.lastPathComponent.hasSuffix(".tar.age") {
                self.askPassphrase("Unlock your export", confirm: false) { self.model.setImport(url, passphrase: $0) }
            } else {
                let warning = NSAlert()
                warning.messageText = "Choose an installation folder or a .tar.age export."
                warning.beginSheetModal(for: window)
            }
        }
    }

    private func looksLikeInstallation(_ directory: URL) -> Bool {
        let files = FileManager.default
        let known = ["voice.sqlite", "phone-system.sqlite", "questions.json", "default-context.json"]
        for location in [directory, directory.appendingPathComponent("data")] {
            if known.contains(where: { files.fileExists(atPath: location.appendingPathComponent($0).path) }) { return true }
        }
        return files.fileExists(atPath: directory.appendingPathComponent("bridge/src/migration.ts").path) &&
            files.fileExists(atPath: directory.appendingPathComponent(".env").path)
    }

    private func askPassphrase(_ heading: String, confirm: Bool, then: @escaping (String) -> Void) {
        guard let window, window.attachedSheet == nil else { return }
        let prompt = NSAlert()
        prompt.messageText = heading
        prompt.informativeText = confirm ? "Choose a passphrase of at least 12 characters. You’ll need it to restore this data." :
            "Enter the passphrase you chose when you exported this data."
        let first = NSSecureTextField(frame: NSRect(x: 0, y: confirm ? 36 : 0, width: 270, height: 26))
        first.placeholderString = "Passphrase"
        first.setAccessibilityLabel("Passphrase")
        let second = NSSecureTextField(frame: NSRect(x: 0, y: 0, width: 270, height: 26))
        second.placeholderString = "Confirm passphrase"
        second.setAccessibilityLabel("Confirm passphrase")
        let fields = NSView(frame: NSRect(x: 0, y: 0, width: 270, height: confirm ? 64 : 28))
        fields.addSubview(first)
        if confirm { fields.addSubview(second); first.nextKeyView = second }
        prompt.accessoryView = fields
        prompt.addButton(withTitle: confirm ? "Export" : "Continue")
        prompt.addButton(withTitle: "Cancel")
        prompt.window.initialFirstResponder = first
        prompt.beginSheetModal(for: window) { result in
            guard result == .alertFirstButtonReturn else { return }
            let passphrase = first.stringValue
            let repeated = second.stringValue
            first.stringValue = ""
            second.stringValue = ""
            guard passphrase.count >= 12, passphrase.utf8.count <= 1_024, (!confirm || passphrase == repeated) else {
                let warning = NSAlert()
                warning.messageText = "Enter a valid passphrase"
                warning.informativeText = "The passphrase must be at least 12 characters. Both entries must match when exporting."
                warning.beginSheetModal(for: window) { _ in self.askPassphrase(heading, confirm: confirm, then: then) }
                return
            }
            then(passphrase)
        }
    }

    @objc private func openDashboard() { model.openDashboard() }
    @objc private func start() { present(); model.start() }
    @objc private func stop() { present(); model.stop() }
    @objc private func restart() { present(); model.restart() }
    @objc private func repair() { present(); model.repair() }
    @objc private func logs() { model.logs() }
    @objc private func toggleStartup() { model.setStartup(model.status?.startup != true) }
    @objc private func checkUpdates() { present(); model.checkUpdates() }
    @objc private func update() { present(); model.update() }
    @objc private func quit() { NSApp.terminate(nil) }
}

if CommandLine.arguments.contains("--version") {
    print(Bundle.main.object(forInfoDictionaryKey: "VoiceCallReleaseVersion") as? String ?? "development")
} else {
    MainActor.assumeIsolated {
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.setActivationPolicy(.accessory)
        app.delegate = delegate
        app.run()
    }
}
