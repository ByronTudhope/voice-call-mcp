import AppKit
import Foundation

#if SPARKLE_ENABLED
import Sparkle

/// A single check, started by the manager after the release and package verify.
@MainActor final class SparkleHandoff: NSObject, SPUUpdaterDelegate {
    private let base: URL
    private let remotePackage: URL
    private var controller: SPUStandardUpdaterController?
    private var checkStarted = false

    init?(localAddress: String, packageAddress: String) {
        guard let local = URL(string: localAddress), local.scheme == "http", local.host == "127.0.0.1",
              let port = local.port, (1024...65535).contains(port), local.user == nil, local.query == nil,
              local.fragment == nil, local.pathComponents.count == 2,
              local.lastPathComponent.range(of: "^[a-f0-9]{48}$", options: .regularExpression) != nil,
              let package = URL(string: packageAddress), package.scheme == "https", package.host == "github.com",
              package.user == nil, package.query == nil, package.fragment == nil,
              package.path.contains("/releases/download/"), package.pathExtension == "pkg" else { return nil }
        base = local
        remotePackage = package
    }

    func start() {
        let updater = SPUStandardUpdaterController(startingUpdater: false, updaterDelegate: self, userDriverDelegate: nil)
        controller = updater
        updater.startUpdater()
        if updater.updater.canCheckForUpdates {
            updater.checkForUpdates(nil)
        } else {
            let alert = NSAlert()
            alert.messageText = "The verified update could not be opened."
            alert.informativeText = "Check for updates again in Voice Call MCP."
            alert.runModal()
            close()
        }
    }

    func feedURLString(for updater: SPUUpdater) -> String? {
        base.appendingPathComponent("appcast.xml").absoluteString
    }

    func updater(_ updater: SPUUpdater, mayPerform updateCheck: SPUUpdateCheck) throws {
        guard updateCheck.rawValue == 0 && !checkStarted else { throw rejectedUpdate() }
        checkStarted = true
    }

    func updater(_ updater: SPUUpdater, shouldProceedWithUpdate item: SUAppcastItem, updateCheck: SPUUpdateCheck) throws {
        guard item.fileURL == remotePackage, item.installationType == "package" else { throw rejectedUpdate() }
    }

    func updater(_ updater: SPUUpdater, willDownloadUpdate item: SUAppcastItem, with request: NSMutableURLRequest) {
        request.url = base.appendingPathComponent(remotePackage.lastPathComponent)
    }

    func updater(_ updater: SPUUpdater, shouldDownloadReleaseNotesForUpdate item: SUAppcastItem) -> Bool { false }

    // The signed package's postinstall script restarts the host and its menu.
    func updaterShouldRelaunchApplication(_ updater: SPUUpdater) -> Bool { false }

    func updater(_ updater: SPUUpdater, didFinishUpdateCycleFor updateCheck: SPUUpdateCheck, error: (any Error)?) {
        close()
    }

    private func close() {
        var request = URLRequest(url: base.appendingPathComponent("close"), timeoutInterval: 2)
        request.httpMethod = "POST"
        Task {
            _ = try? await URLSession.shared.data(for: request)
            NSApp.terminate(nil)
        }
    }

    private func rejectedUpdate() -> NSError {
        NSError(domain: "com.voicecallmcp.app", code: 1,
                userInfo: [NSLocalizedDescriptionKey: "The update does not match the verified release selected by the manager."])
    }
}
#endif
