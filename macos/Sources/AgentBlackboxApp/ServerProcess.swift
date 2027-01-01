import Foundation
import Darwin

@MainActor
final class ServerProcess: ObservableObject {
    @Published private(set) var url: URL?
    @Published private(set) var errorMessage: String?
    @Published private(set) var isStarting = false

    private var process: Process?
    private var outputPipe: Pipe?
    private var outputBuffer = Data()
    private var readyContinuation: CheckedContinuation<URL, Error>?
    private var readyTimeoutTask: Task<Void, Never>?
    private let resourcesRootOverride: URL?
    private let cacheRootOverride: URL?

    init(resourcesRoot: URL? = nil, cacheRoot: URL? = nil) {
        resourcesRootOverride = resourcesRoot
        cacheRootOverride = cacheRoot
    }

    func start(sessionsDirectory: URL? = nil) async {
        guard !isStarting, url == nil else { return }
        isStarting = true
        errorMessage = nil

        do {
            let readyURL = try await launchSidecar(sessionsDirectory: sessionsDirectory)
            try await verifyServer(at: readyURL)
            url = readyURL
        } catch {
            errorMessage = error.localizedDescription
            stopSynchronously()
        }
        isStarting = false
    }

    func stop() async {
        stopSynchronously()
        url = nil
    }

    func stopSynchronously(timeout: TimeInterval = 5) {
        readyTimeoutTask?.cancel()
        readyTimeoutTask = nil
        if let readyContinuation {
            self.readyContinuation = nil
            readyContinuation.resume(throwing: StartupError.cancelled)
        }
        guard let process else { return }
        outputPipe?.fileHandleForReading.readabilityHandler = nil
        if process.isRunning {
            process.terminate()
            let deadline = Date().addingTimeInterval(timeout)
            while process.isRunning && Date() < deadline {
                Thread.sleep(forTimeInterval: 0.05)
            }
            if process.isRunning {
                _ = kill(process.processIdentifier, SIGKILL)
                process.waitUntilExit()
            }
        }
        self.process = nil
        outputPipe = nil
        outputBuffer.removeAll()
        isStarting = false
    }

    static func parseReadyLine(_ line: String) -> URL? {
        guard line.hasPrefix("READY "),
              let candidate = URL(string: String(line.dropFirst(6))),
              candidate.scheme == "http",
              candidate.host == "127.0.0.1",
              let port = candidate.port,
              (1...65535).contains(port),
              candidate.path == "/overview",
              candidate.query == nil,
              candidate.fragment == nil
        else {
            return nil
        }
        return candidate
    }

    private func launchSidecar(sessionsDirectory: URL?) async throws -> URL {
        let resourceRoot: URL
        if let resourcesRootOverride {
            resourceRoot = resourcesRootOverride
        } else if let bundledResources = Bundle.main.resourceURL?.appendingPathComponent("AgentBlackbox") {
            resourceRoot = bundledResources
        } else {
            throw StartupError.missingResources("应用资源目录不可用。请先通过脚本构建完整 .app。")
        }
        let nodeURL = resourceRoot.appendingPathComponent("node")
        let entryURL = resourceRoot.appendingPathComponent("dist/desktop-server.js")
        guard FileManager.default.isExecutableFile(atPath: nodeURL.path) else {
            throw StartupError.missingResources("未找到随应用打包的 Node runtime：\(nodeURL.path)")
        }
        guard FileManager.default.fileExists(atPath: entryURL.path) else {
            throw StartupError.missingResources("未找到本地服务入口：\(entryURL.path)")
        }

        let child = Process()
        let pipe = Pipe()
        child.executableURL = nodeURL
        child.arguments = [entryURL.path]
        child.currentDirectoryURL = resourceRoot
        child.standardOutput = pipe
        child.standardError = pipe

        var environment = ProcessInfo.processInfo.environment
        let fileManager = FileManager.default
        let caches = cacheRootOverride ?? fileManager.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("AgentBlackbox", isDirectory: true)
        environment["BLACKBOX_CACHE"] = caches.appendingPathComponent("overview", isDirectory: true).path
        environment["BLACKBOX_EVENT_CACHE"] = caches.appendingPathComponent("events", isDirectory: true).path
        environment["BLACKBOX_SNAPSHOT_CACHE"] = caches.appendingPathComponent("snapshots", isDirectory: true).path
        environment["BLACKBOX_PARENT_PID"] = String(ProcessInfo.processInfo.processIdentifier)
        environment["BLACKBOX_PRICING"] = resourceRoot.appendingPathComponent("disabled-pricing.json").path
        environment["BLACKBOX_DESKTOP_APP"] = "1"
        if let sessionsDirectory {
            environment["DSH_SESSIONS_DIR"] = sessionsDirectory.path
            environment.removeValue(forKey: "DSH_HOME")
        }
        child.environment = environment

        process = child
        outputPipe = pipe
        outputBuffer.removeAll()

        return try await withCheckedThrowingContinuation { continuation in
            readyContinuation = continuation
            readyTimeoutTask = Task { @MainActor [weak self] in
                do {
                    try await Task.sleep(for: .seconds(15))
                } catch {
                    return
                }
                guard let self, let continuation = self.readyContinuation else { return }
                self.readyContinuation = nil
                self.readyTimeoutTask = nil
                continuation.resume(throwing: StartupError.readyTimeout)
                self.stopSynchronously()
            }
            pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
                let data = handle.availableData
                guard !data.isEmpty else { return }
                Task { @MainActor [weak self] in
                    self?.consume(data)
                }
            }
            child.terminationHandler = { [weak self] terminated in
                Task { @MainActor [weak self] in
                    self?.childTerminated(status: terminated.terminationStatus)
                }
            }

            do {
                try child.run()
            } catch {
                readyContinuation = nil
                readyTimeoutTask?.cancel()
                readyTimeoutTask = nil
                continuation.resume(throwing: error)
            }
        }
    }

    private func consume(_ data: Data) {
        outputBuffer.append(data)
        while let newline = outputBuffer.firstIndex(of: 0x0A) {
            let lineData = outputBuffer.prefix(upTo: newline)
            outputBuffer.removeSubrange(...newline)
            let line = String(decoding: lineData, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
            guard let continuation = readyContinuation else { continue }
            guard line.hasPrefix("READY ") else { continue }
            readyContinuation = nil
            readyTimeoutTask?.cancel()
            readyTimeoutTask = nil
            guard let readyURL = Self.parseReadyLine(line) else {
                continuation.resume(throwing: StartupError.invalidReadyLine(line))
                return
            }
            continuation.resume(returning: readyURL)
        }
    }

    private func childTerminated(status: Int32) {
        readyTimeoutTask?.cancel()
        readyTimeoutTask = nil
        if let continuation = readyContinuation {
            readyContinuation = nil
            continuation.resume(throwing: StartupError.earlyExit(status))
            return
        }
        guard process?.terminationStatus == status, url != nil else { return }
        process = nil
        url = nil
        errorMessage = "本地服务意外退出（状态码 \(status)）。请重试启动。"
    }

    private func verifyServer(at url: URL) async throws {
        var request = URLRequest(url: url)
        request.timeoutInterval = 4
        let (_, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
            throw StartupError.unhealthyServer
        }
    }

    private enum StartupError: LocalizedError {
        case missingResources(String)
        case invalidReadyLine(String)
        case earlyExit(Int32)
        case readyTimeout
        case unhealthyServer
        case cancelled

        var errorDescription: String? {
            switch self {
            case .missingResources(let detail): detail
            case .invalidReadyLine(let line): "本地服务返回了无效启动地址：\(line)"
            case .earlyExit(let status): "本地服务在就绪前退出（状态码 \(status)）。"
            case .readyTimeout: "本地服务在 15 秒内没有报告就绪，已停止启动进程。"
            case .unhealthyServer: "本地服务已启动，但首页没有返回 HTTP 200。"
            case .cancelled: "本地服务启动已取消。"
            }
        }
    }
}
