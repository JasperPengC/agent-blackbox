# Changelog

## [Unreleased]

## [0.4.0] - 2027-01-02

### Changed

- Keep the narrow inspector drawer and phone-width metrics rail resizable; local layout preferences now include the stacked rail height.
- Declare the DSH runtime floor as `>=0.2.0-rc.2` with no upper bound, and use peer range `*`; document the installation floor separately from per-version acceptance evidence so frequent host releases do not require a plugin release for each version.
- Latest `0.4.1-alpha.2` passed isolated Web-profile tarball install, sidebar/iframe entry, overview/compare/reliability routes, page-error checks, splitter keyboard adjustment and the “Follow host” theme control; the alpha desktop host was not separately accepted.
- Record that `0.4.0-rc.2` passed an isolated official CLI install, plugin-manager tarball install, auth, and Blackbox route check. The Web profile rendered the dashboard fixture with its metrics, tool waterfall, analysis, comparison entry, and timeline visible at 1280×720. A separate DSH-seeded empty session confirmed the narrow 390×844 and 390×480 shell layout. In the isolated DSH desktop host, a runtime-written retry-positive session showed its 1/1 card, the plugin followed host theme changes, and a dynamic local Codex session retained a non-empty waterfall and timeline at about 526 CSS px with no page-level horizontal overflow. The changing session was not a controlled fixture; production logs still have no real retry-positive sample.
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
