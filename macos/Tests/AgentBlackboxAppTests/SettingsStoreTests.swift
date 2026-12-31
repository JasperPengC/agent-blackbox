import Foundation
import XCTest
@testable import AgentBlackboxApp

final class SettingsStoreTests: XCTestCase {
    func testDirectoryPrecedenceAndSettingsOutsideSelectedTree() throws {
        let home = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: home) }
        let store = SettingsStore(homeDirectory: home)
        let selected = home.appendingPathComponent("custom-dsh/sessions")
        var settings = AppSettings()

        XCTAssertEqual(store.resolve(environment: [:]).path.path, home.appendingPathComponent(".dsh/sessions").path)
        XCTAssertEqual(store.resolve(environment: ["DSH_HOME": "/env/home"]).path.path, "/env/home/sessions")
        XCTAssertEqual(store.resolve(environment: ["DSH_SESSIONS_DIR": "/env/sessions", "DSH_HOME": "/env/home"]).path.path, "/env/sessions")

        let nextHome = try makeNextHome("selected-home", under: home)
        try writeNextLocation(home: nextHome.path, store: store)
        let nextLocation = store.resolve(environment: ["DSH_DESKTOP_NEXT_HOME": "/next/environment-home"])
        XCTAssertEqual(nextLocation.path.path, nextHome.appendingPathComponent("sessions").path)
        XCTAssertEqual(nextLocation.source, .dshNextLocation)
        XCTAssertEqual(
            store.resolve(environment: ["DSH_HOME": "/env/home"]).path.path,
            "/env/home/sessions"
        )
        XCTAssertEqual(
            store.resolve(environment: ["DSH_SESSIONS_DIR": "/env/sessions", "DSH_HOME": "/env/home"]).path.path,
            "/env/sessions"
        )

        settings.selectedSessionsDirectory = selected.path
        try store.save(settings)
        let resolved = store.resolve(environment: [
            "DSH_SESSIONS_DIR": "/env/sessions",
            "DSH_HOME": "/env/home",
            "DSH_DESKTOP_NEXT_HOME": "/next/environment-home",
        ])
        XCTAssertEqual(resolved.path, selected)
        XCTAssertEqual(resolved.source, .appSelection)
        XCTAssertFalse(store.settingsURL.path.hasPrefix(selected.path))
        let attributes = try FileManager.default.attributesOfItem(atPath: store.settingsURL.path)
        XCTAssertEqual((attributes[.posixPermissions] as? NSNumber)?.intValue, 0o600)
        XCTAssertEqual(store.load(), settings)
    }

    func testNextEnvironmentHomeIsUsedWhenLocationFileIsMissingOrInvalid() throws {
        let home = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: home) }
        let store = SettingsStore(homeDirectory: home)
        let environment = ["DSH_DESKTOP_NEXT_HOME": "/next/environment-home"]

        let missing = store.resolve(environment: environment)
        XCTAssertEqual(missing.path.path, "/next/environment-home/sessions")
        XCTAssertEqual(missing.source, .environmentNextHome)

        try writeNextLocationJSON("{\"home\":\"relative/home\"}", store: store)
        let invalid = store.resolve(environment: environment)
        XCTAssertEqual(invalid.path.path, "/next/environment-home/sessions")
        XCTAssertEqual(invalid.source, .environmentNextHome)
        XCTAssertEqual(store.resolve(environment: [:]).path.path, home.appendingPathComponent(".dsh/sessions").path)
    }

    func testNextLocationAcceptsBomAndRequiresAnAbsoluteHomePath() throws {
        let home = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: home) }
        let store = SettingsStore(homeDirectory: home)
        let nextHome = try makeNextHome("absolute-home", under: home)
        try writeNextLocationJSON("\u{FEFF}{\"home\":\(try jsonString(nextHome.path))}", store: store)
        let pointerBefore = try Data(contentsOf: store.dshNextLocationURL)

        XCTAssertEqual(store.resolve(environment: [:]).path.path, nextHome.appendingPathComponent("sessions").path)
        XCTAssertEqual(store.resolve(environment: [:]).source, .dshNextLocation)
        XCTAssertEqual(try Data(contentsOf: store.dshNextLocationURL), pointerBefore)
    }

    func testNextLocationSymlinkIsRejected() throws {
        let home = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: home) }
        let store = SettingsStore(homeDirectory: home)
        let target = home.appendingPathComponent("outside.json")
        let nextHome = try makeNextHome("hidden-home", under: home)
        try Data("{\"home\":\(try jsonString(nextHome.path))}".utf8).write(to: target)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: target.path)
        try FileManager.default.createDirectory(at: store.dshNextLocationURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        try FileManager.default.createSymbolicLink(at: store.dshNextLocationURL, withDestinationURL: target)

        let resolved = store.resolve(environment: ["DSH_DESKTOP_NEXT_HOME": "/next/fallback-home"])
        XCTAssertEqual(resolved.path.path, "/next/fallback-home/sessions")
        XCTAssertEqual(resolved.source, .environmentNextHome)
    }

    func testNextLocationWithSymlinkHomeIsRejected() throws {
        let home = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: home) }
        let store = SettingsStore(homeDirectory: home)
        let realHome = try makeNextHome("real-home", under: home)
        let symlinkHome = home.appendingPathComponent("next-homes/linked-home")
        try FileManager.default.createSymbolicLink(at: symlinkHome, withDestinationURL: realHome)
        try writeNextLocation(home: symlinkHome.path, store: store)

        let resolved = store.resolve(environment: ["DSH_DESKTOP_NEXT_HOME": "/next/fallback-home"])
        XCTAssertEqual(resolved.path.path, "/next/fallback-home/sessions")
        XCTAssertEqual(resolved.source, .environmentNextHome)
    }

    func testNextLocationMustBePrivateAndWithinDshReadLimit() throws {
        let home = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: home) }
        let store = SettingsStore(homeDirectory: home)
        let fallback = ["DSH_DESKTOP_NEXT_HOME": "/next/fallback-home"]

        try writeNextLocationJSON("{\"home\":\"/next/non-private-home\"}", store: store, mode: 0o644)
        XCTAssertEqual(store.resolve(environment: fallback).source, .environmentNextHome)
        let permissions = try FileManager.default.attributesOfItem(atPath: store.dshNextLocationURL.path)[.posixPermissions] as? NSNumber
        XCTAssertEqual(permissions?.intValue, 0o644)

        try writeNextLocationJSON(String(repeating: " ", count: 1_048_577), store: store)
        XCTAssertEqual(store.resolve(environment: fallback).source, .environmentNextHome)
    }

    func testUnknownSchemaLoadsDefaults() throws {
        let home = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: home) }
        let store = SettingsStore(homeDirectory: home)
        try FileManager.default.createDirectory(at: store.settingsURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("{\"schemaVersion\":2,\"selectedSessionsDirectory\":\"/ignored\"}".utf8).write(to: store.settingsURL)

        XCTAssertEqual(store.load(), AppSettings())
    }

    func testSettingsSymlinkIsRejected() throws {
        let home = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: home) }
        let store = SettingsStore(homeDirectory: home)
        try FileManager.default.createDirectory(at: store.settingsURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        let outside = home.appendingPathComponent("outside.json")
        try Data("{}".utf8).write(to: outside)
        try FileManager.default.createSymbolicLink(at: store.settingsURL, withDestinationURL: outside)

        XCTAssertEqual(store.load(), AppSettings())
        XCTAssertThrowsError(try store.save(AppSettings()))
    }

    func testPickerResolvesDshHomeToSessionsChild() {
        XCTAssertEqual(
            SettingsStore.sessionsDirectory(for: URL(fileURLWithPath: "/tmp/dsh-home")).path,
            "/tmp/dsh-home/sessions"
        )
        XCTAssertEqual(
            SettingsStore.sessionsDirectory(for: URL(fileURLWithPath: "/tmp/dsh-home/sessions")).path,
            "/tmp/dsh-home/sessions"
        )
    }

    private func temporaryDirectory() throws -> URL {
        let directory = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Caches/AgentBlackbox-SettingsStoreTests")
            .appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory
    }

    private func makeNextHome(_ name: String, under root: URL) throws -> URL {
        let directory = root.appendingPathComponent("next-homes/\(name)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory
    }

    private func writeNextLocation(home: String, store: SettingsStore) throws {
        try writeNextLocationJSON("{\"home\":\(try jsonString(home))}", store: store)
    }

    private func writeNextLocationJSON(_ json: String, store: SettingsStore, mode: Int = 0o600) throws {
        let url = store.dshNextLocationURL
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(json.utf8).write(to: url)
        try FileManager.default.setAttributes([.posixPermissions: mode], ofItemAtPath: url.path)
    }

    private func jsonString(_ string: String) throws -> String {
        String(decoding: try JSONEncoder().encode(string), as: UTF8.self)
    }

}
