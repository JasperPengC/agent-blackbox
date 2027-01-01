import SwiftUI
import WebKit

struct DashboardView: View {
    @ObservedObject var server: ServerProcess
    let settingsStore: SettingsStore
    @State private var directory = ResolvedSessionDirectory(path: URL(fileURLWithPath: "/"), source: .defaultDirectory)
    @State private var sessionCount = 0
    @State private var directoryError: String?

    var body: some View {
        VStack(spacing: 0) {
            directoryBar
            Divider()
            Group {
                if let url = server.url {
                    DashboardWebView(url: url)
                } else if server.isStarting {
                    VStack(spacing: 12) {
                        ProgressView()
                        Text("正在启动本地会话服务…")
                            .foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    ContentUnavailableView {
                        Label("无法启动 Agent Blackbox", systemImage: "shippingbox")
                    } description: {
                        Text(server.errorMessage ?? "本地服务尚未启动。")
                            .textSelection(.enabled)
                    } actions: {
                        Button("重试") { restartServer() }
                            .keyboardShortcut(.defaultAction)
                    }
                    .frame(minWidth: 360, minHeight: 480)
                }
            }
        }
        .frame(minWidth: 360, minHeight: 480)
        .task {
            directory = settingsStore.resolve(environment: ProcessInfo.processInfo.environment)
            refreshDirectoryStatus()
            if server.url == nil && !server.isStarting {
                await server.start(sessionsDirectory: directory.path)
            }
        }
    }

    private var directoryBar: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(directory.path.path)
                    .font(.system(.caption, design: .monospaced))
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .textSelection(.enabled)
                Text(directoryStatus)
                    .font(.caption)
                    .foregroundStyle(directoryError == nil ? Color.secondary : Color.red)
            }
            Spacer(minLength: 8)
            Button("更改目录…") { chooseDirectory() }
            if directoryError != nil {
                Button("重新选择") { chooseDirectory() }
                    .buttonStyle(.borderedProminent)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
    }

    private var directoryStatus: String {
        if let directoryError { return "无法读取：\(directoryError)" }
        return "\(directory.source.rawValue) · 可读 · \(sessionCount) 个 DSH 会话"
    }

    private func refreshDirectoryStatus() {
        do {
            let projects = try FileManager.default.contentsOfDirectory(
                at: directory.path,
                includingPropertiesForKeys: [.isDirectoryKey]
            )
            var count = 0
            for project in projects where (try? project.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true {
                let sessions = try FileManager.default.contentsOfDirectory(
                    at: project,
                    includingPropertiesForKeys: [.isDirectoryKey]
                )
                for session in sessions where (try? session.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true {
                    if FileManager.default.fileExists(atPath: session.appendingPathComponent("session.v4.jsonl.zstd").path) {
                        count += 1
                    }
                }
            }
            sessionCount = count
            directoryError = nil
        } catch {
            sessionCount = 0
            directoryError = "检查权限或选择其他目录"
        }
    }

    private func chooseDirectory() {
        guard let selected = SessionDirectoryPicker.pickDirectory() else { return }
        do {
            var settings = settingsStore.load()
            settings.selectedSessionsDirectory = selected.path
            try settingsStore.save(settings)
            directory = ResolvedSessionDirectory(path: selected, source: .appSelection)
            refreshDirectoryStatus()
            restartServer()
        } catch {
            directoryError = "无法保存应用设置。请检查应用支持目录权限。"
        }
    }

    private func restartServer() {
        Task {
            await server.stop()
            await server.start(sessionsDirectory: directory.path)
        }
    }
}

private struct DashboardWebView: NSViewRepresentable {
    let url: URL

    func makeNSView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.setValue(false, forKey: "drawsBackground")
        view.load(URLRequest(url: url))
        return view
    }

    func updateNSView(_ nsView: WKWebView, context: Context) {
        guard nsView.url != url else { return }
        nsView.load(URLRequest(url: url))
    }
}
