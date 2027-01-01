import AppKit
import Foundation
import Darwin

@main
@MainActor
struct ServerProcessAcceptance {
    static func main() async {
        do {
            try await run()
        } catch {
            fputs("macOS sidecar lifecycle acceptance failed: \(error.localizedDescription)\n", stderr)
            exit(1)
        }
    }

    private static func run() async throws {
        guard CommandLine.arguments.count == 4 else {
            throw AcceptanceError.usage
        }
        let resourcesRoot = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        let cacheRoot = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
        let sessionsDirectory = URL(fileURLWithPath: CommandLine.arguments[3], isDirectory: true)
        let server = ServerProcess(resourcesRoot: resourcesRoot, cacheRoot: cacheRoot)
        defer { server.stopSynchronously(timeout: 1) }

        await server.start(sessionsDirectory: sessionsDirectory)
        guard let readyURL = server.url else {
            throw AcceptanceError.startup(server.errorMessage ?? "No READY URL was returned.")
        }

        var healthComponents = URLComponents(url: readyURL, resolvingAgainstBaseURL: false)
        healthComponents?.path = "/api/health"
        guard let healthURL = healthComponents?.url else { throw AcceptanceError.invalidHealthURL }
        var healthRequest = URLRequest(url: healthURL)
        healthRequest.timeoutInterval = 3
        let (_, healthResponse) = try await URLSession.shared.data(for: healthRequest)
        guard (healthResponse as? HTTPURLResponse)?.statusCode == 200 else {
            throw AcceptanceError.unhealthy
        }

        let delegate = AppLifecycleDelegate()
        delegate.server = server
        delegate.applicationWillTerminate(Notification(name: NSApplication.willTerminateNotification))
        var stoppedRequest = URLRequest(url: healthURL)
        stoppedRequest.timeoutInterval = 1
        do {
            _ = try await URLSession.shared.data(for: stoppedRequest)
            throw AcceptanceError.portStillServing
        } catch let error as AcceptanceError {
            throw error
        } catch {
            guard let urlError = error as? URLError,
                  [.cannotConnectToHost, .networkConnectionLost, .notConnectedToInternet].contains(urlError.code)
            else {
                throw AcceptanceError.unexpectedStopError(error.localizedDescription)
            }
        }

        print("macOS lifecycle passed: READY, HTTP 200, app termination delegate cleanup, and loopback port release; sessions/cache were isolated under a temporary directory.")
    }

    private enum AcceptanceError: LocalizedError {
        case usage
        case startup(String)
        case invalidHealthURL
        case unhealthy
        case portStillServing
        case unexpectedStopError(String)

        var errorDescription: String? {
            switch self {
            case .usage: "Usage: ServerProcessAcceptance <resources-root> <cache-root> <sessions-dir>"
            case .startup(let detail): "Sidecar did not start: \(detail)"
            case .invalidHealthURL: "Could not construct the sidecar health URL."
            case .unhealthy: "Sidecar health endpoint did not return HTTP 200."
            case .portStillServing: "Sidecar still served requests after graceful stop."
            case .unexpectedStopError(let detail): "Unexpected error while checking port release: \(detail)"
            }
        }
    }
}
