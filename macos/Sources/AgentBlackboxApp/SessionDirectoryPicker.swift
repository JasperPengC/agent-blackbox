import AppKit
import Foundation

enum SessionDirectoryPicker {
    @MainActor
    static func pickDirectory() -> URL? {
        let panel = NSOpenPanel()
        panel.title = "选择 DSH 会话目录"
        panel.message = "选择 sessions 目录，或选择包含 sessions 子目录的 DSH 主目录。"
        panel.prompt = "选择"
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = false
        guard panel.runModal() == .OK, let selected = panel.url else { return nil }
        return SettingsStore.sessionsDirectory(for: selected)
    }
}
