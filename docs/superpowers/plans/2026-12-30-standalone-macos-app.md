# Standalone macOS App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a native local Agent Blackbox app that opens its existing dashboard, reads DSH sessions without changing DSH data, and can be installed in `/Applications`.

**Architecture:** A SwiftUI/AppKit window hosts the existing Web UI in WKWebView. A bundled Node sidecar runs the existing server on loopback and an ephemeral port; app-specific environment variables keep caches outside the DSH profile. Sparkle is a later signed-distribution phase.

**Tech Stack:** Swift 6, SwiftUI, AppKit, WebKit, SwiftPM, bundled Node.js, existing TypeScript/Node core, Sparkle (update phase only).

**Spec:** `docs/superpowers/specs/2026-12-30-standalone-macos-app.md`

## Global Constraints

- Resolve the session source in this order: app selection, `DSH_SESSIONS_DIR`, `DSH_HOME/sessions`, the home in DSH NEXT's `desktop-next-location.json`, `DSH_DESKTOP_NEXT_HOME/sessions` when the location file is missing or rejected, then `~/.dsh/sessions`.
- Read only the absolute `home` field in `~/Library/Application Support/DSH NEXT/home/desktop-next-location.json`; reject non-regular, linked, non-private, oversized, malformed, or non-absolute inputs. Never write into DSH NEXT's settings directory. `desktop-next-last-home.json` is a launch-history record, not the selected-home config.
- The app must not write into `~/.dsh`; its cache root is `~/Library/Caches/AgentBlackbox` and its settings root is `~/Library/Application Support/AgentBlackbox`.
- Bind the server to `127.0.0.1` only and stop the child Node process when the app closes.
- Do not read DSH provider secrets, model configuration, or plugin configuration.
- Build and verify a local x86_64 app before adding a universal release build.
- Keep automatic updates disabled until a signed update feed and Developer ID notarization are available.
- Keep all work local; do not push, tag, publish, notarize, or upload artifacts in this plan.

---

### Task 1: Add a deterministic desktop-server contract

**Files:**
- Modify: `src/server.ts`
- Create: `src/desktop-server.ts`
- Modify: `src/cli.ts`
- Test: `test/server.test.ts`
- Test: `test/desktop-server.test.ts`

**Interfaces:**
- `startServer({ file, host: '127.0.0.1', port: 0 })` returns the actual OS-assigned port and URL.
- The desktop entry starts the server with the bundled demo fixture as its primary view source, disables external browser launch, and emits one machine-readable `READY <url>` line after listen succeeds.
- A SIGTERM stops the server and exits with status 0.

- [x] **Step 1: Add a failing port-zero server test.** Added coverage for the actual ephemeral port, HTTP response, and port release.
- [x] **Step 2: Run the focused test and observe the wrong-port failure.** Confirmed the test exposed the requested-port/actual-port mismatch before the fix.
- [x] **Step 3: Return the bound port from `server.address()`.** The server now returns the OS-assigned port while preserving the existing nonzero-port fallback.
- [x] **Step 4: Add desktop-server ready/stop tests.** Added the desktop ready line and process-stop contract checks.
- [x] **Step 5: Implement the desktop entry.** The entry serves the bundled demo on loopback without opening an external browser and emits READY after listen succeeds.
- [x] **Step 6: Run focused tests, typecheck, and build.** The Node desktop-server contract is complete; the current full core suite passes **276/276**, with typecheck and build passing.

### Task 2: Isolate desktop app storage from DSH

**Files:**
- Modify: `src/desktop-server.ts`
- Modify: `macos/Sources/AgentBlackboxApp/ServerProcess.swift`
- Test: `test/desktop-server.test.ts`

**Interfaces:**
- The native host sets `BLACKBOX_CACHE`, `BLACKBOX_EVENT_CACHE`, and `BLACKBOX_SNAPSHOT_CACHE` under `~/Library/Caches/AgentBlackbox` before launching the sidecar; the desktop entry has matching safe defaults and preserves explicit overrides.
- The native host sets an app-owned pricing path, avoiding DSH pricing/profile fallback. Normal CLI and DSH plugin defaults remain unchanged.
- The session source is `DSH_SESSIONS_DIR` and stays read-only; settings are owned by the macOS app and live under its Application Support directory.

- [x] **Step 1: Test desktop cache roots.** `desktop-server.test.ts` verifies app-owned cache defaults and explicit environment overrides.
- [x] **Step 2: Isolate desktop cache and pricing behavior.** `ServerProcess` sends cache paths to the app cache and pricing to an app resource path; CLI/plugin defaults are unchanged. The desktop marker also selects a pricing note that does not direct users to edit DSH profile files; a regression test covers this copy.
- [x] **Step 3: Add sidecar lifecycle tests.** The test suite verifies READY, loopback UI, SIGTERM shutdown and parent-process exit cleanup.
- [x] **Step 4: Verify a real read-only DSH source.** The installed app returned aggregate session data; content and metadata hashes matched before and after requests.
- [x] **Step 5: Wire session and cache environment values before sidecar start.** The Swift host passes the chosen DSH sessions directory and app-owned cache paths.
- [x] **Step 6: Run focused tests and the full core gate.** `npm test` passed **276/276**, `npm run typecheck` passed, and `npm run build` passed.

### Task 3: Build a native SwiftUI/WKWebView shell

**Files:**
- Create: `macos/Package.swift`
- Create: `macos/Sources/AgentBlackboxApp/AgentBlackboxApp.swift`
- Create: `macos/Sources/AgentBlackboxApp/ServerProcess.swift`
- Create: `macos/Sources/AgentBlackboxApp/DashboardView.swift`
- Create: `macos/Sources/AgentBlackboxApp/Info.plist`
- Create: `script/build_and_run.sh`
- Create: `.codex/environments/environment.toml`
- Create: `macos/Scripts/ServerProcessAcceptance.swift`
- Create: `script/accept-macos-lifecycle.sh`

**Interfaces:**
- `ServerProcess.start(sessionsDirectory:) async` launches the bundled Node sidecar and stores its URL only after a valid READY line and successful GET `/overview` response. Optional resource/cache roots support isolated acceptance runs; the normal app continues to use its bundle and user cache directory.
- `ServerProcess.stop() async` sends termination, waits at most five seconds, then reports a child-process failure rather than leaving an orphan.
- The SwiftUI app owns one `ServerProcess`, loads the returned URL in `WKWebView`, and stops it from both normal quit and startup-error paths.

- [x] **Step 1: Add an isolated process lifecycle acceptance harness.** `script/accept-macos-lifecycle.sh` compiles the real `ServerProcess` and `AppLifecycleDelegate` without XCTest and injects temporary resource, cache, and session roots. A fresh `swift test --package-path macos` run fails with `no such module 'XCTest'`; `xcode-select -p` points to `/Library/Developer/CommandLineTools`, `xcrun --find xctest` reports no utility, and no Xcode app is installed under `/Applications`.
- [x] **Step 2: Create the SwiftPM GUI target.** Created the macOS 14 SwiftUI target and WebKit shell.
- [x] **Step 3: Implement the app window and WKWebView.** The native window opens the loopback UI and provides a recoverable startup-error state.
- [x] **Step 4: Implement sidecar process ownership.** The app launches the bundled Node sidecar, receives READY, verifies the overview endpoint and sidecar health, and owns shutdown. Isolated acceptance invokes `applicationWillTerminate` and verifies cleanup; it does not simulate the GUI close event.
- [x] **Step 5: Add the canonical build/run script.** `script/build_and_run.sh` builds and stages the release `.app`, bundled Node runtime and core resources, ad-hoc signs it, and supports the documented local modes.
- [x] **Step 6: Add the Codex Run action after the script exists.** `.codex/environments/environment.toml` points the Run action at `./script/build_and_run.sh`.
- [ ] **Step 7: Run local app lifecycle verification.** Release build, READY/overview loading, sidecar health, native visual inspection, and isolated application-termination-delegate/port-release acceptance have passed. Keep the installed app open for the user; the real GUI final-window-close event remains unverified. XCTest is blocked by the missing framework described above.

### Task 4: Add read-only DSH directory selection and app-owned preferences

**Files:**
- Modify: `macos/Sources/AgentBlackboxApp/AgentBlackboxApp.swift`
- Create: `macos/Sources/AgentBlackboxApp/SettingsStore.swift`
- Create: `macos/Sources/AgentBlackboxApp/SessionDirectoryPicker.swift`
- Test: `macos/Tests/AgentBlackboxAppTests/SettingsStoreTests.swift`
- Modify: `README.md`
- Modify: `README.en.md`

**Interfaces:**
- `SettingsStore` reads/writes only `~/Library/Application Support/AgentBlackbox/settings.json` with schema version 1.
- Directory precedence is explicit app selection, inherited `DSH_SESSIONS_DIR`, inherited `DSH_HOME/sessions`, DSH NEXT's read-only selected home, `DSH_DESKTOP_NEXT_HOME/sessions` as fallback, then `~/.dsh/sessions`.
- The DSH NEXT pointer follows its `readPrivateFile` contract (regular non-symlink file, maximum 1 MiB, UTF-8 with optional BOM) and `home` must be an absolute path to an existing real directory tree. The standalone app additionally requires the pointer to be owned by the current user and inaccessible to group/other users; invalid pointer states fall back without creating DSH files.
- Do not read DSH NEXT `desktop-next-last-home.json`, profile config, or credentials. Only `desktop-next-location.json` selects its home.
- The directory picker selects a sessions directory; selecting a DSH home directory resolves to its `sessions` child. App settings do not copy credentials or DSH profile files.

- [x] **Step 1: Add settings round-trip and path-precedence tests.** XCTest cases cover precedence, persistence, schema fallback, file mode and path isolation. XCTest itself cannot load in this Command Line Tools SDK, so an executable Swift harness separately verified precedence, persistence and mode `0600`.
- [x] **Step 2: Implement versioned app-only settings storage.** Unknown schema versions default safely; writes are atomic and mode `0600`; symlink settings paths are rejected.
- [x] **Step 3: Add a directory picker and clear source status.** The window shows the resolved path, source, readability and session count, with a reselect action on errors. Directory selection restarts the sidecar on the chosen path.
- [ ] **Step 4: Finish real selected-home and isolated-source acceptance.** The installed app visibly loads its native window and the existing overview from the fallback `~/.dsh/sessions` source; a prior source-integrity check found no changes to source file contents or metadata. The local DSH NEXT source confirms `desktop-next-location.json` selects the home, while `desktop-next-last-home.json` records launch history only; with the selection pointer absent, the app's fallback matches the host's own `DSH_DESKTOP_NEXT_HOME` / `~/.dsh` behavior. A custom selected-home pointer is not present on this machine, so its real path has not been exercised by the app; synthetic precedence and pointer-validation checks passed separately. RC2 desktop retry-card, theme-following, and roughly 526 CSS px non-empty waterfall/timeline results are recorded in the regression acceptance, but they validate the DSH plugin host, not the standalone app process lifecycle.
- [x] **Step 5: Document the app's exact data behavior.** Chinese and English README sections describe build, `/Applications` install, default path and overrides, app cache, read-only sessions, and excluded DSH profile data.
- [x] **Step 6: Reuse DSH NEXT's saved home read-only.** SettingsStore reads only the DSH NEXT location pointer, validates its file/path, preserves app and DSH environment precedence, and falls back to `DSH_DESKTOP_NEXT_HOME` or `~/.dsh` without writing in the DSH NEXT tree. README, spec, and acceptance notes distinguish this pointer from the last-launch record.

### Task 5: Package and install the local x86_64 app

**Files:**
- Modify: `script/build_and_run.sh`
- Create: `script/verify-macos-app.sh`
- Modify: `docs/superpowers/specs/2026-12-30-standalone-macos-app.md`
- Modify: `README.md`
- Modify: `README.en.md`

**Interfaces:**
- `script/build_and_run.sh --build-only` builds and verifies the local app without starting or stopping an app instance. `script/verify-macos-app.sh <app-path>` validates bundle executable, minimum OS, architecture, bundled Node version, required core/web/fixture resources, codesign validity, and absence of appcast configuration.
- Local install copies the built app to `/Applications/Agent Blackbox.app` only after `--verify` and the verification script pass.

- [x] **Step 1: Add bundle verification checks.** `script/verify-macos-app.sh` validates the app bundle and its required resources.
- [x] **Step 1a: Add a non-disruptive build mode.** `--build-only` stages and verifies the local bundle without stopping the running preview or replacing the installed app.
- [x] **Step 2: Build and stage the x86_64 app.** Built the local x86_64 release bundle with the machine's Node.js `v24.18` runtime; the app bundle and required resources verify successfully.
- [ ] **Step 3: Run app smoke tests.** Release build, READY, overview endpoint, sidecar health, and visible native UI passed. The isolated lifecycle harness invokes the app termination delegate and verifies child-process shutdown and port cleanup; the real final-window close event remains unverified because the installed app is being left open for the user.
- [x] **Step 4: Install the verified local app.** `./script/build_and_run.sh --install` rebuilt, verified, installed and launched `/Applications/Agent Blackbox.app`; installed bundle verification and loopback health passed.
- [x] **Step 5: Record local-only signing state.** The local bundle uses an ad-hoc signature. It is not Developer ID signed or notarized and is not ready for public distribution.

### Task 6: Add signed automatic updates only after distribution credentials exist

**Files:**
- Modify: `macos/Package.swift`
- Create: `macos/Sources/AgentBlackboxApp/UpdateController.swift`
- Create: `script/verify-update-signature.sh`
- Create: `docs/releases/macos-update.md`
- Modify: `README.md`
- Modify: `README.en.md`

**Interfaces:**
- `UpdateController` is unavailable in local-only builds and is enabled only when the signed release configuration supplies a feed URL.
- Release builds verify the Sparkle EdDSA update signature before presenting an install action; no private update key is stored in Git or app resources.
- The release gate requires a Developer ID signed/hardened app, accepted notarization, appcast metadata bound to the tested artifact, and a verified downgrade/network-failure path.

- [ ] **Step 1: Keep updater disabled in local builds.** Assert that an empty release feed config hides update actions and performs no network request.
- [ ] **Step 2: Add the release-only updater dependency and config.** Pin Sparkle, inject a feed URL at build time, and keep private signing material in a protected release secret store.
- [ ] **Step 3: Add update artifact verification.** Check current and next app version, EdDSA signature, code signature, architecture, and appcast enclosure digest before offering an update.
- [ ] **Step 4: Verify failure cases.** Test invalid update signature, interrupted download, server error, older version, and successful newer signed version; failed updates leave the installed app launchable.
- [ ] **Step 5: Enable only after distribution readiness.** Record Developer ID identity, notarization acceptance, feed ownership, key custody, and an approved rollback plan before enabling the release feed.

## Current blockers

- The selected developer directory is Command Line Tools; SwiftPM release build succeeds, but its SDK lacks the XCTest framework. A fresh `swift test --package-path macos` run reports `no such module 'XCTest'`; `xcrun --find xctest` also fails and `/Applications` contains no Xcode app. Native XCTest unit tests remain unavailable; the standalone `ServerProcess` lifecycle acceptance passes without XCTest.
- The DSH NEXT source in the installed `app.asar` identifies `desktop-next-location.json` as the selected-home config and `desktop-next-last-home.json` as last-launch history. The current machine has no `desktop-next-location.json`; the app therefore resolves to `DSH_DESKTOP_NEXT_HOME` if inherited, otherwise `~/.dsh/sessions`. No DSH profile/provider/model/plugin content is part of this resolution.
- The local x86_64 app bundles Node.js `v24.18` and has a verified ad-hoc signature. There are zero valid Developer ID identities, no notarization, and no update feed; automatic updates remain disabled.
- `/Applications/Agent Blackbox.app` is installed and currently running; native visual inspection passed and the overview is visible. The app resolved to `~/.dsh/sessions` because this machine has no DSH NEXT `desktop-next-location.json`; inspection of the running DSH NEXT source confirms that this is also its default when no pointer or environment override exists. `--build-only` built and bundle-verified a fresh local copy without stopping the installed app or sidecar. The isolated lifecycle harness invoked `applicationWillTerminate`, verified child-process cleanup and port release, and left the installed process intact; the real GUI final-window-close event remains unverified. The last source-only pricing-help copy fix and lifecycle harness are not installed in the running preview. A real custom DSH NEXT pointer acceptance still needs a pointer to exist.
- DSH `0.4.0-rc.2` desktop plugin acceptance is complete for the scoped RC2 checks: controlled retry-positive card, host theme following, and a dynamic non-empty waterfall/timeline in a roughly 526 CSS px window. The narrow sample was a changing local Codex session, not a controlled fixture. Production retry-positive logs remain absent; see the regression acceptance for that separate boundary.

## Plan self-review

- Spec coverage: server contract and lifecycle are covered by Tasks 1 and 3; cache isolation by Task 2; DSH path handling by Task 4; local install by Task 5; updater by Task 6.
- Storage tests verify DSH source immutability and app cache ownership.
- Update credentials remain a later gate and are not needed to build or run the local app.
