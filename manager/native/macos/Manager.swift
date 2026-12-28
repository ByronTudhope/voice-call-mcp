import AppKit
import Foundation
import SwiftUI

private let appName = "Voice Call MCP"
private let installedBundle = "/Applications/Voice Call MCP.app"
private let managerLabel = "com.voicecallmcp.manager"

struct InstallationStatus: Decodable {
    let installed: Bool
    let running: Bool
    let state: String
    let engine: String
    let engineState: String
    let version: String
    let channel: String?
    let dashboard: String
    let message: String
    let startup: Bool
    let updateAvailable: Bool
    let retained: Bool?
    let dataPath: String?
    let checkout: String?

    var headline: String {
        switch state {
        case "running": return "Running"
        case "stopped": return "Stopped"
        case "unhealthy": return "Needs attention"
        default: return "Ready to set up"
        }
    }

    var engineName: String {
        switch engine.lowercased() {
        case "docker", "docker desktop": return "Docker Desktop"
        case "colima": return "Colima"
        case "": return "Container engine"
        default: return engine
        }
    }
}

private struct ManagerError: Decodable { let error: String }

private struct CommandResult: Sendable {
    let output: Data
    let exitCode: Int32
    let cancelled: Bool

    var text: String { String(decoding: output, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines) }

    var error: String {
        let message = (try? JSONDecoder().decode(ManagerError.self, from: output))?.error
        return message ?? (text.isEmpty ? "The manager could not complete this request." : String(text.prefix(2_000)))
    }
}

private final class ManagerCommand: @unchecked Sendable {
    private let executable: URL
    private let arguments: [String]
    private let input: Data?
    private let progress: (@Sendable (String) -> Void)?
    private let lock = NSLock()
    private var running: Process?
    private var interrupted = false

    init(_ executable: URL, _ arguments: [String], input: Data? = nil, progress: (@Sendable (String) -> Void)? = nil) {
        self.executable = executable
        self.arguments = arguments
        self.input = input
        self.progress = progress
    }

    func cancel() {
        lock.lock()
        interrupted = true
        running?.interrupt()
        lock.unlock()
    }

    func run() -> CommandResult {
        let process = Process()
        process.executableURL = executable
        process.arguments = arguments
        var environment = ProcessInfo.processInfo.environment
        environment["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/Applications/Docker.app/Contents/Resources/bin:/usr/bin:/bin:/usr/sbin:/sbin:" + (environment["PATH"] ?? "")
        process.environment = environment
        let inputPipe = input.map { _ in Pipe() }
        process.standardInput = inputPipe.map { $0 as Any } ?? FileHandle.nullDevice
        let stdout = Pipe()
        process.standardOutput = stdout
        let stderr = progress.map { _ in Pipe() }
        process.standardError = stderr.map { $0 as Any } ?? FileHandle.nullDevice

        lock.lock()
        if interrupted {
            lock.unlock()
            return CommandResult(output: Data(), exitCode: 1, cancelled: true)
        }
        do {
            try process.run()
            running = process
            lock.unlock()
        } catch {
            lock.unlock()
            return CommandResult(output: Data(), exitCode: 1, cancelled: false)
        }
        if let inputPipe, let input {
            try? inputPipe.fileHandleForWriting.write(contentsOf: input)
            try? inputPipe.fileHandleForWriting.close()
        }
        if let reader = stderr?.fileHandleForReading, let progress {
            DispatchQueue.global(qos: .utility).async {
                var buffer = Data()
                while let chunk = try? reader.read(upToCount: 4096), !chunk.isEmpty {
                    buffer.append(chunk)
                    while let newline = buffer.firstIndex(of: 10) {
                        let line = String(decoding: buffer[..<newline], as: UTF8.self)
                        buffer.removeSubrange(...newline)
                        if !line.isEmpty { progress(String(line.prefix(240))) }
                    }
                    if buffer.count > 4096 { buffer.removeAll() }
                }
            }
        }
        let output = stdout.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        lock.lock()
        running = nil
        let cancelled = interrupted
        lock.unlock()
        return CommandResult(output: output, exitCode: process.terminationStatus, cancelled: cancelled)
    }
}

@MainActor final class ManagerModel: ObservableObject {
    @Published private(set) var status: InstallationStatus?
    @Published private(set) var busy: String?
    @Published private(set) var cancelling = false
    @Published private(set) var error: String?
    @Published private(set) var announcement: String?
    @Published private(set) var exportedPath: String?
    @Published var channel = "stable"
    @Published var enableLoginAfterSetup = false
    @Published private(set) var importSource: URL?

    let inApplications = Bundle.main.bundlePath == installedBundle
    var controlsChanged: (() -> Void)?
    var showLogs: ((String) -> Void)?
    var removed: ((InstallationStatus?) -> Void)?

    private var operation: ManagerCommand?
    private var reading = false
    private var installInProgress = false
    private var importPassphrase: String?

    var canCancel: Bool { installInProgress && !cancelling }
    private var executable: URL {
        Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/voice-call-manager")
    }

    func refresh() {
        guard !reading && operation == nil else { return }
        reading = true
        let command = ManagerCommand(executable, ["status", "--json"] + (inApplications ? [] : ["--offline"]))
        Task {
            let reply = await Task.detached(priority: .utility) { command.run() }.value
            reading = false
            guard operation == nil else { return }
            if acceptStatus(reply) {
                controlsChanged?()
            } else if status == nil {
                error = reply.error
            }
        }
    }

    func startDaemon() {
        guard inApplications, let plist = Bundle.main.url(forResource: "manager", withExtension: "plist") else { return }
        let launchctl = URL(fileURLWithPath: "/bin/launchctl")
        let domain = "gui/\(getuid())"
        Task.detached(priority: .utility) {
            let service = "\(domain)/\(managerLabel)"
            let existing = ManagerCommand(launchctl, ["print", service]).run()
            if existing.exitCode != 0 {
                _ = ManagerCommand(launchctl, ["bootstrap", domain, plist.path]).run()
            } else {
                _ = ManagerCommand(launchctl, ["kickstart", service]).run()
            }
        }
    }

    func install() {
        var args = ["install", "--channel", channel]
        if let importSource { args += ["--source", importSource.path] }
        if status?.engineState == "missing" { args.append("--install-engine") }
        if status?.engineState == "stopped" { args.append("--start-engine") }
        perform(args + ["--progress"], label: "Preparing Voice Call MCP…", installed: true, passphrase: importPassphrase)
    }

    func setImport(_ source: URL?, passphrase: String? = nil) {
        importSource = source
        importPassphrase = passphrase
    }

    func cancelInstall() {
        guard canCancel else { return }
        cancelling = true
        busy = "Cancelling setup…"
        operation?.cancel()
    }

    func openDashboard() { perform(["open"], label: "Opening dashboard…") }
    func start() {
        perform(["start"] + (status?.engineState == "stopped" ? ["--start-engine"] : []), label: "Starting Voice Call MCP…")
    }
    func stop() { perform(["stop"], label: "Stopping Voice Call MCP…") }
    func restart() { perform(["restart"], label: "Restarting Voice Call MCP…") }
    func repair() { perform(["repair"], label: "Repairing Voice Call MCP…") }
    func checkUpdates() { perform(["check-update"], label: "Checking for updates…") }
    func update() { perform(["update", "--component", "all"], label: "Preparing verified updates…") }
    func setStartup(_ enabled: Bool) {
        perform(["startup", enabled ? "on" : "off"], label: "Updating start at login…")
    }
    func exportData(to target: URL, passphrase: String) {
        perform(["export", "--output", target.path], label: "Exporting your data…", passphrase: passphrase)
    }
    func uninstall(purge: Bool) {
        perform(["uninstall", "--confirm"] + (purge ? ["--purge-data"] : []), label: "Uninstalling Voice Call MCP…")
    }

    func logs() {
        guard operation == nil else { return }
        let command = ManagerCommand(executable, ["logs"])
        operation = command
        busy = "Reading diagnostics…"
        error = nil
        controlsChanged?()
        Task {
            let reply = await Task.detached(priority: .utility) { command.run() }.value
            operation = nil
            busy = nil
            controlsChanged?()
            if reply.exitCode == 0 { showLogs?(reply.text.isEmpty ? "No diagnostic entries are available." : reply.text) }
            else { error = reply.error }
        }
    }

    private func acceptStatus(_ result: CommandResult) -> Bool {
        guard result.exitCode == 0,
              let decoded = try? JSONDecoder().decode(InstallationStatus.self, from: result.output), !decoded.state.isEmpty else { return false }
        if status == nil || decoded.retained == true {
            channel = decoded.channel ?? "stable"
        }
        status = decoded
        return true
    }

    private func perform(_ args: [String], label: String, installed: Bool = false, passphrase: String? = nil) {
        guard inApplications && operation == nil && busy == nil else { return }
        let progress: (@Sendable (String) -> Void)?
        if installed {
            progress = { [weak self] stage in
                Task { @MainActor in
                    if self?.installInProgress == true && self?.cancelling == false { self?.busy = stage }
                }
            }
        } else { progress = nil }
        let command = ManagerCommand(executable, args + ["--json"],
                                     input: passphrase.map { Data(($0 + "\n").utf8) }, progress: progress)
        operation = command
        installInProgress = installed
        busy = label
        error = nil
        announcement = nil
        exportedPath = nil
        controlsChanged?()
        Task {
            let reply = await Task.detached(priority: .userInitiated) { command.run() }.value
            operation = nil
            installInProgress = false
            busy = nil
            cancelling = false
            if reply.cancelled {
                announcement = "Setup cancelled. You can try again."
            } else if reply.exitCode != 0 {
                error = reply.error
            } else {
                _ = acceptStatus(reply)
                if args.first == "uninstall" {
                    removed?(status)
                } else if args.first == "check-update" {
                    announcement = status?.updateAvailable == true ? "An update is available." : "No update is available."
                } else if args.first == "export" {
                    announcement = "Your data was exported."
                    exportedPath = args.last
                } else if installed && status?.running == true {
                    setImport(nil)
                    startDaemon()
                    busy = "Opening dashboard…"
                    controlsChanged?()
                    if enableLoginAfterSetup {
                        let login = ManagerCommand(executable, ["startup", "on", "--json"])
                        let loginReply = await Task.detached(priority: .utility) { login.run() }.value
                        if loginReply.exitCode != 0 { announcement = "Start at login could not be enabled. You can retry it in the menu." }
                    }
                    // The private first-use claim is opened by the core, never by the public dashboard URL.
                    let browser = ManagerCommand(executable, ["open", "--json"])
                    let opened = await Task.detached(priority: .utility) { browser.run() }.value
                    if opened.exitCode != 0 { error = opened.error }
                    busy = nil
                }
            }
            controlsChanged?()
            refresh()
        }
    }
}
