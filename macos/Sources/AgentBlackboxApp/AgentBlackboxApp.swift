import SwiftUI

@main
struct AgentBlackboxApp: App {
    @NSApplicationDelegateAdaptor(AppLifecycleDelegate.self) private var lifecycle
    @StateObject private var server = ServerProcess()

    var body: some Scene {
        WindowGroup("Agent Blackbox") {
            DashboardView(server: server, settingsStore: SettingsStore())
                .onAppear { lifecycle.server = server }
        }
        .defaultSize(width: 1200, height: 780)
        .windowResizability(.contentMinSize)
    }
}
