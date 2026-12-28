# Changelog

## [Unreleased]

### Changed

- Align the declared runtime range to the existing `0.2.x` line, tested `0.3.0-rc.3`, and current npm `latest` / `next` `0.4.0-rc.1`.
- Record that `0.4.0-rc.1` passed isolated official CLI/Web-profile install, auth, and route checks plus Chromium rendering at desktop and narrow viewports, including an embedded host-theme mutation with a visible tooltip. Electron desktop rendering remains untested.
- Load the complete session-switcher list through paginated requests so older sessions remain selectable in large local histories.

## [0.1.0] - 2026-10-25

First public release.

### Added

- Sidebar entry and full-size panel for the agent-blackbox dashboard inside
  DeepSeek Harness.
- Live session monitoring, timeline replay, per-agent attribution and the
  cross-session cost overview, all served from the host process.
- Self-contained package: compiled core (`core/`) and renderer (`web/`) are
  bundled, so the plugin works without a separate agent-blackbox install.
- Bundled synthetic fixture used when no local session exists.
