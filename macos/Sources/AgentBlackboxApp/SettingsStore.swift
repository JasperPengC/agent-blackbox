import Foundation
import Darwin

struct AppSettings: Codable, Equatable {
    var schemaVersion = 1
    var selectedSessionsDirectory: String? = nil
}

struct ResolvedSessionDirectory: Equatable {
    enum Source: String {
        case appSelection = "应用选择"
        case environmentSessions = "DSH_SESSIONS_DIR"
        case environmentHome = "DSH_HOME/sessions"
        case dshNextLocation = "DSH NEXT 保存目录"
        case environmentNextHome = "DSH_DESKTOP_NEXT_HOME"
        case defaultDirectory = "默认目录"
    }

    let path: URL
    let source: Source
}

struct SettingsStore {
    let homeDirectory: URL
    private let fileManager = FileManager.default

    init(homeDirectory: URL = FileManager.default.homeDirectoryForCurrentUser) {
        self.homeDirectory = homeDirectory.standardizedFileURL
    }

    var settingsURL: URL {
        homeDirectory.appendingPathComponent("Library/Application Support/AgentBlackbox/settings.json")
    }

    var dshNextLocationURL: URL {
        homeDirectory.appendingPathComponent("Library/Application Support/DSH NEXT/home/desktop-next-location.json")
    }

    func load() -> AppSettings {
        do {
            try validateSettingsLocation()
            let data = try Data(contentsOf: settingsURL)
            let settings = try JSONDecoder().decode(AppSettings.self, from: data)
            return settings.schemaVersion == 1 ? settings : AppSettings()
        } catch {
            return AppSettings()
        }
    }

    func save(_ settings: AppSettings) throws {
        guard settings.schemaVersion == 1 else { throw SettingsError.unsupportedSchema }
        try validateSettingsLocation()
        let directory = settingsURL.deletingLastPathComponent()
        try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
        try validateSettingsLocation()
        let data = try JSONEncoder.prettyEncoder.encode(settings)
        try data.write(to: settingsURL, options: .atomic)
        guard chmod(settingsURL.path, mode_t(S_IRUSR | S_IWUSR)) == 0 else {
            throw SettingsError.permissions(errno)
        }
    }

    func resolve(environment: [String: String]) -> ResolvedSessionDirectory {
        let settings = load()
        if let selected = settings.selectedSessionsDirectory, !selected.isEmpty {
            return ResolvedSessionDirectory(path: URL(fileURLWithPath: selected).standardizedFileURL, source: .appSelection)
        }
        if let selected = environment["DSH_SESSIONS_DIR"], !selected.isEmpty {
            return ResolvedSessionDirectory(path: URL(fileURLWithPath: selected).standardizedFileURL, source: .environmentSessions)
        }
        if let dshHome = environment["DSH_HOME"], !dshHome.isEmpty {
            return ResolvedSessionDirectory(path: URL(fileURLWithPath: dshHome).appendingPathComponent("sessions").standardizedFileURL, source: .environmentHome)
        }
        if let nextHome = readDshNextSelectedHome() {
            return ResolvedSessionDirectory(
                path: nextHome.appendingPathComponent("sessions", isDirectory: true),
                source: .dshNextLocation
            )
        }
        if let nextHome = environment["DSH_DESKTOP_NEXT_HOME"], !nextHome.isEmpty {
            return ResolvedSessionDirectory(
                path: URL(fileURLWithPath: nextHome).appendingPathComponent("sessions", isDirectory: true).standardizedFileURL,
                source: .environmentNextHome
            )
        }
        return ResolvedSessionDirectory(
            path: homeDirectory.appendingPathComponent(".dsh/sessions"),
            source: .defaultDirectory
        )
    }

    static func sessionsDirectory(for selectedURL: URL) -> URL {
        let selected = selectedURL.standardizedFileURL
        if selected.lastPathComponent == "sessions" { return selected }
        return selected.appendingPathComponent("sessions", isDirectory: true)
    }

    private func readDshNextSelectedHome() -> URL? {
        var information = stat()
        guard lstat(dshNextLocationURL.path, &information) == 0,
              information.st_mode & mode_t(S_IFMT) == mode_t(S_IFREG),
              information.st_uid == geteuid(),
              information.st_mode & mode_t(0o077) == 0,
              information.st_size <= 1_048_576,
              let contents = try? String(contentsOf: dshNextLocationURL, encoding: .utf8)
        else {
            return nil
        }

        let json = contents.hasPrefix("\u{FEFF}") ? String(contents.dropFirst()) : contents
        guard let data = json.data(using: .utf8),
              let document = try? JSONSerialization.jsonObject(with: data),
              let object = document as? [String: Any],
              let homePath = object["home"] as? String,
              homePath.hasPrefix("/")
        else {
            return nil
        }

        let selectedHome = URL(fileURLWithPath: homePath).standardizedFileURL
        return isRealDirectoryTree(at: selectedHome) ? selectedHome : nil
    }

    private func isRealDirectoryTree(at url: URL) -> Bool {
        let path = url.standardizedFileURL.path
        guard path.hasPrefix("/") else { return false }

        var current = URL(fileURLWithPath: "/", isDirectory: true)
        for component in url.standardizedFileURL.pathComponents.dropFirst() {
            current.appendPathComponent(component, isDirectory: true)
            var information = stat()
            guard lstat(current.path, &information) == 0,
                  information.st_mode & mode_t(S_IFMT) == mode_t(S_IFDIR)
            else {
                return false
            }
        }
        return true
    }

    private func validateSettingsLocation() throws {
        let paths = [
            homeDirectory.appendingPathComponent("Library"),
            homeDirectory.appendingPathComponent("Library/Application Support"),
            settingsURL.deletingLastPathComponent(),
            settingsURL,
        ]
        for url in paths where isSymbolicLink(atPath: url.path) {
            throw SettingsError.unsafeLocation
        }
    }

    private func isSymbolicLink(atPath path: String) -> Bool {
        var information = stat()
        guard lstat(path, &information) == 0 else { return false }
        return (information.st_mode & mode_t(S_IFMT)) == mode_t(S_IFLNK)
    }

    enum SettingsError: Error {
        case unsafeLocation
        case unsupportedSchema
        case permissions(Int32)
    }
}

private extension JSONEncoder {
    static var prettyEncoder: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return encoder
    }
}
