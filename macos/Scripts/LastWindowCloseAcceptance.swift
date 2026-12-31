import AppKit
import Darwin
import Foundation

@main
@MainActor
struct LastWindowCloseAcceptance {
    static func main() async {
        do {
            try await run()
        } catch {
            fputs("macOS last-window-close acceptance failed: \(error.localizedDescription)\n", stderr)
            exit(1)
        }
    }

    private static func run() async throws {
        guard CommandLine.arguments.count == 5 else {
            throw AcceptanceError.usage
        }

        let resourcesRoot = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        let cacheRoot = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
        let sessionsDirectory = URL(fileURLWithPath: CommandLine.arguments[3], isDirectory: true)
        let evidenceURL = URL(fileURLWithPath: CommandLine.arguments[4])

        let app = NSApplication.shared
        app.setActivationPolicy(.regular)

        let lifecycle = AppLifecycleDelegate()
        let server = ServerProcess(resourcesRoot: resourcesRoot, cacheRoot: cacheRoot)
        defer { server.stopSynchronously(timeout: 1) }
        lifecycle.server = server
        let lifecycleRecorder = LifecycleAcceptanceDelegate(lifecycle: lifecycle, evidenceURL: evidenceURL)
        app.delegate = lifecycleRecorder

        await server.start(sessionsDirectory: sessionsDirectory)
        guard let readyURL = server.url else {
            throw AcceptanceError.startup(server.errorMessage ?? "No READY URL was returned.")
        }

        let healthURL = try healthEndpoint(from: readyURL)
        try await verifyHealth(at: healthURL)
        let sidecarPID = try await waitForListenerPID(port: readyURL.port ?? 0)
        guard sidecarPID != getpid() else {
            throw AcceptanceError.invalidSidecarPID
        }
        lifecycleRecorder.sidecarPID = sidecarPID
        lifecycleRecorder.port = readyURL.port ?? 0
        lifecycleRecorder.writeEvidence()

        let window = NSWindow(
            contentRect: NSRect(x: 80, y: 80, width: 380, height: 140),
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: false
        )
        window.title = "Agent Blackbox Lifecycle Acceptance"
        window.contentView = NSView(frame: window.contentRect(forFrameRect: window.frame))
        window.isReleasedWhenClosed = false
        let windowRecorder = WindowCloseRecorder()
        window.delegate = windowRecorder
        lifecycleRecorder.windowRecorder = windowRecorder
        // Order behind the user's current windows without activating this isolated harness.
        window.orderBack(nil)
        guard window.isVisible else { throw AcceptanceError.windowWasNotVisible }

        Timer.scheduledTimer(withTimeInterval: 0.25, repeats: false) { _ in
            window.performClose(nil)
        }
        Timer.scheduledTimer(withTimeInterval: 8, repeats: false) { _ in
            Task { @MainActor in
                guard app.isRunning else { return }
                lifecycleRecorder.watchdogTriggered = true
                fputs("last-window close did not terminate the acceptance app within 8 seconds\n", stderr)
                app.terminate(nil)
            }
        }

        app.run()
        // NSApplication.terminate exits the process after applicationWillTerminate; the
        // delegate writes a small anonymous evidence file for the parent shell to assert.
    }

    private static func healthEndpoint(from readyURL: URL) throws -> URL {
        guard var components = URLComponents(url: readyURL, resolvingAgainstBaseURL: false) else {
            throw AcceptanceError.invalidHealthURL
        }
        components.path = "/api/health"
        guard let url = components.url else { throw AcceptanceError.invalidHealthURL }
        return url
    }

    private static func verifyHealth(at url: URL) async throws {
        var request = URLRequest(url: url)
        request.timeoutInterval = 3
        let (_, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
            throw AcceptanceError.unhealthy
        }
    }

    private static func waitForListenerPID(port: Int) async throws -> pid_t {
        guard (1...65535).contains(port) else { throw AcceptanceError.invalidHealthURL }
        for _ in 0..<40 {
            if let pid = try listenerPID(port: port) { return pid }
            try await Task.sleep(for: .milliseconds(100))
        }
        throw AcceptanceError.listenerMissing
    }

    private static func listenerPID(port: Int) throws -> pid_t? {
        let process = Process()
        let output = Pipe()
        process.executableURL = URL(fileURLWithPath: "/usr/sbin/lsof")
        process.arguments = ["-nP", "-t", "-iTCP:\(port)", "-sTCP:LISTEN"]
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        try process.run()
        process.waitUntilExit()

        let data = output.fileHandleForReading.readDataToEndOfFile()
        guard process.terminationStatus == 0,
              let firstLine = String(data: data, encoding: .utf8)?.split(whereSeparator: \.isNewline).first,
              let pid = pid_t(String(firstLine))
        else {
            return nil
        }
        return pid
    }

    private enum AcceptanceError: LocalizedError {
        case usage
        case startup(String)
        case invalidHealthURL
        case invalidSidecarPID
        case unhealthy
        case listenerMissing
        case windowWasNotVisible

        var errorDescription: String? {
            switch self {
            case .usage:
                "Usage: LastWindowCloseAcceptance <resources-root> <cache-root> <sessions-dir> <evidence-file>"
            case .startup(let detail):
                "Sidecar did not start: \(detail)"
            case .invalidHealthURL:
                "Could not construct the sidecar health URL."
            case .invalidSidecarPID:
                "The loopback listener PID was not a sidecar process."
            case .unhealthy:
                "Sidecar health endpoint did not return HTTP 200."
            case .listenerMissing:
                "Could not find the sidecar listener PID with lsof."
            case .windowWasNotVisible:
                "The isolated acceptance window could not be made visible without activation; refusing to claim last-visible-window coverage."
            }
        }
    }
}

@MainActor
private final class LifecycleAcceptanceDelegate: NSObject, NSApplicationDelegate {
    private let lifecycle: AppLifecycleDelegate
    private let evidenceURL: URL
    weak var windowRecorder: WindowCloseRecorder?
    var sidecarPID: pid_t = 0
    var port = 0
    var watchdogTriggered = false
    private(set) var lastWindowCloseDecision: Bool?
    private(set) var didTerminate = false

    init(lifecycle: AppLifecycleDelegate, evidenceURL: URL) {
        self.lifecycle = lifecycle
        self.evidenceURL = evidenceURL
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        let decision = lifecycle.applicationShouldTerminateAfterLastWindowClosed(sender)
        lastWindowCloseDecision = decision
        return decision
    }

    func applicationWillTerminate(_ notification: Notification) {
        lifecycle.applicationWillTerminate(notification)
        didTerminate = true
        writeEvidence()
    }

    func writeEvidence() {
        let evidence = [
            "windowClosed=\(windowRecorder?.didClose == true)",
            "shouldTerminate=\(lastWindowCloseDecision == true)",
            "didTerminate=\(didTerminate)",
            "watchdog=\(watchdogTriggered)",
            "sidecarPID=\(sidecarPID)",
            "port=\(port)",
        ].joined(separator: "\n") + "\n"
        try? Data(evidence.utf8).write(to: evidenceURL, options: .atomic)
    }
}

@MainActor
private final class WindowCloseRecorder: NSObject, NSWindowDelegate {
    private(set) var didClose = false

    func windowWillClose(_ notification: Notification) {
        didClose = true
    }
}
