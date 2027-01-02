# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

[中文](CHANGELOG.md) · English

## [Unreleased]

## [0.4.0] - 2027-01-02

### Added

- Dashboard splitters resize the side panels and bottom timeline. The narrow inspector drawer can be resized from its left edge, and the phone-width metrics rail from its bottom edge. Visible grips and wider hit areas make them easier to find; keyboard controls adjust or reset each size, preferences stay local, and the center stage fills the remaining space.

### Fixed

- Codex tool returns without an exit code are shown as “returned; outcome not recorded,” without a question mark or a prominent “0 successes.” Plain JSON output is no longer treated as exit-status metadata.
- Calls with an unrecorded outcome retain their tool-category color; red is reserved for explicit failures, and the status text still says the outcome was not recorded.
- Tool counts distinguish recorded outcomes from calls still waiting for a result. Diagnostics separate oversized records and unmeasured lines from actual parse issues.
- Agent cards no longer present thinking narration as progress or repeat tool names and Markdown markers.
- Choosing “Read full session” now carries the full-read flag into event, tool, retry, and session-list requests. Native decode failures show their concrete error and offer an explicit retry.

## [0.3.0] - 2027-01-01

### Added

- A DSH retry-diagnostics tab shows scheduled, started, and subsequent assistant activity, preserves retry context, and filters out evidence beyond the current replay position.
- A reliability page groups cross-session tool failures, unknown results, and DSH retry record issues with exact event links and scan coverage.
- `blackbox case capture/verify` saves strictly redacted structural classification cases with mode 0600; offline verification never runs an agent.
- `blackbox reliability snapshot/compare` exports schema v3 anonymous snapshots with separate raw, opaque raw, and DSH source-integrity counts. Comparisons require confirmation of the same session set and block the regression gate when coverage is incomparable.
- The current comparator rejects schema v1/v2 snapshots; cross-version acceptance must audit legacy raw coverage explicitly instead of silently treating an old snapshot as v3.
- Explicitly marked DSH internal telemetry after retry start no longer suppresses the provisional “no activity observed through the current record” signal; unknown raw events, truncation, and decoder issues still suppress it. Acceptance distinguishes real-session coverage from fixed regression fixtures when no real positive sample exists.
- The DSH adapter projects only schema-validated compaction-summary model calls and tool-registry `developer/message` append metadata without message bodies. Replace operations, source references, unknown fields and malformed events remain opaque raw, so incomplete coverage still blocks comparison.
- `model/selection` is projected only after strict official-schema validation as a redacted route-choice marker with its native sequence. Provider/model values are omitted, and the marker is not treated as a request or post-retry agent activity; malformed and unknown structures remain opaque raw.
- DSH approval and image-offload events are projected only after pairing and ordered-surface checks on a stable complete source. Deprecated team roster/mailbox records retain only redacted types and native seqs; message bodies are discarded, and queued/delivered pairing is never inferred. Strict marker projection now also covers `compaction/prune`, `goal/change`, `subagent/descriptor`, and `team/task`: closed schemas validate nested fields, and any malformed row rejects that entire event type. Prune additionally requires its shadowed span to match the current surface and an immediately adjacent replace with `sourceEventSeqs` to cite that span. Markers retain only type and seq and discard sensitive payloads. Unknown structures remain opaque, and production retry-positive evidence is still missing; a controlled positive cannot replace it.
- DSH zstd coverage detects stray bytes before or after frames, incomplete frames, and files that change during a scan; an incomplete or unstable full source blocks snapshot comparison.
- The DSH-specific reliability scan reads complete sessions in a background worker for coverage checks. Ordinary session browsing keeps the large-file tail fast path, and sources that do not reach a stable EOF still block complete coverage.
- The page downloads redacted cases and anonymous snapshots and compares selected snapshots locally in the browser.
- The DSH session switcher now pages through the full session list so older retry sessions are not hidden by a global 300-item cap. The plugin manifest declares an open `engines.dsh: >=0.2.0-rc.2` floor and an optional `peerDependencies: *`; the host supplies DSH runtime, so npm should not resolve the prerelease-only peer during installation. The host installation floor stays separate from per-version acceptance evidence. The desktop DSH NEXT `0.3.0-rc.3`, official RC2, and alpha `0.4.1-alpha.2` Web-profile evidence and its limits are listed in the plugin README; the open range does not mean future versions have all passed. Production logs still lack a real retry-positive sample.
- When the DSH host changes themes, an already-visible theme tooltip now updates immediately.
- A live refresh or completed snapshot index now restores the tool waterfall when calls arrive. Narrow layouts keep the session-comparison entry and provide an expandable analysis rail for token usage, blocking attribution, and session composition; the replay footer reserves room for the timeline.
- The panel rail adapts to viewport width. On narrow screens the event inspector becomes a drawer, and reliability and retry cards reflow to avoid horizontal overflow. The side panels and timeline can also be resized.
- The latest DSH alpha, `0.4.1-alpha.2`, passed isolated Web-profile entry, routing, page-error, splitter, and host-theme checks; the alpha desktop instance was not separately accepted, as documented in the plugin README.

## [0.2.1] - 2026-12-05

### Fixed

- DSH embeds recognize the host's `color-scheme` and `data-ds-*` markers, follow the
  host by default and redraw immediately on changes. Transparent backgrounds no
  longer imply a dark theme.
- Temporary embed and URL themes do not overwrite standalone preferences; saved
  manual themes no longer lock embedded pages to an outdated host theme.

### Distribution

- First npm release of the core as `agent-blackbox-core`, retaining the `blackbox` CLI.
  The npm package `agent-blackbox` is an independent project maintained by someone else.

## [0.2.0] - 2026-12-05

The installable package is available from the [GitHub Release](https://github.com/JasperPengC/agent-blackbox/releases/tag/v0.2.0). Commands,
actual results and synthetic screenshots are in the [local acceptance record](docs/releases/v0.2.0-acceptance.md).
The DSH plugin development copy remains `private: true` at `0.1.1`, independently
of the core version.

### Added

- Explicit successful, failed and unknown tool results, with separate counts for
  calls awaiting a result. CLI, replay KPIs, waterfall and overview share these
  semantics. Success rate includes only explicitly successful and failed results.
- `/api/meta` exposes `coverage: full | tail` and parse `diagnostics`: discarded
  lines, lines salvaged as raw, raw events, truncated content, and up to 20 issues
  with file-relative line numbers. Appends accumulate diagnostics; workers, disk
  caches and first-paint snapshots preserve them. Session switches clear old diagnostics.
- Keyboard-accessible first/previous/next failure buttons in the transport bar and
  details drawer, ordered by `seq` for `error` events and explicit `ok:false` tool
  results. Navigation visits shared timestamps individually, pauses playback,
  opens details and does not wrap at boundaries.
- `GET /api/failures?direction=first|next|previous` returns `{ count, index, event }`.
  Next/previous require a safe non-negative integer `seq`; invalid parameters return
  400 and no target returns `index: null, event: null`. Supports `file` / `full=1`,
  avoiding a download of every event payload.

### Fixed

- Codex results use structured errors, exit codes and standard execution-result
  headers. Missing or mistyped `ok` is unknown; ordinary output containing `error`
  is not failure evidence. Output text is retained and explicit errors take precedence.
- If either comparison lacks pricing, its cost and the cost delta/percentage show
  unknown, with API `deltas.cost: null`; priced zero costs remain valid. Old caches
  are invalidated for the revised statistics semantics.
- Incomplete NDJSON lines are deferred and repeated reads do not double-count.
  Query `seq` values are consecutive safe integers starting at 0 in file admission order;
  extreme, regressing or sparse source sequences cannot consume query space or drop later events.
  Optional `sourceSeq` retains a renumbered source sequence; salvaged lines without a valid
  source sequence use `sourceSeq: null`.
- Tool statistics and spans pair by `session` / `call`, so reused IDs across sessions
  retain the correct successful, failed and unknown results. Spans include `session`, repeated
  results cannot overwrite closed spans, and report pending counts use projected open calls.
  Old caches are invalidated.
- Live changes reproject the current time while paused with following disabled, retaining
  the playhead, playback state and selected failure details. Native rebuilds continue to
  clear old failure cursors and details.
- Event lists remained empty after opening/switching sessions until a tab was clicked;
  session switches now also default to following the latest position again.
- Focus-mode playback near the session end displayed `跳过 Infinity:NaN:NaN`.
- Closing failure details restores the actual trigger captured before asynchronous
  navigation; successive drawer navigation preserves the original external entry.
- Darkened light-theme event-time and active-follow text; detail JSON uses theme text
  colors. Contrast audits cover diagnostics, details and enabled failure buttons,
  and replace existing theme URL parameters.
  Installation smoke tests check the failure-navigation module and API.

### Compatibility and limitations

- The envelope remains schema v1 with 17 event kinds; new fields are compatible extensions.
- Native adapters leave discarded/salvaged line counts as `null` because they are
  unmeasured. Full-file/tail scope describes file bytes read, not completeness of
  upstream information. Truncated raw content is marked explicitly.
- Native sessions larger than 24 MB default to an 8 MB tail; “加载全部” (load all)
  or `full=1` requests the full file. Changes decode the selected range and rebuild
  the index, closing old details. In-place rewrites with unchanged summaries require
  a manual page refresh. Existing runtime and plugin limitations still apply.

## [0.1.0] - 2026-10-25

First public release.

### Added

- Event-sourced session model with 17 event kinds, checkpointed indexing and
  seek that is independent of session size.
- Adapters for DeepSeek Harness (`.zstd`), Claude Code, Codex, ACP and recorded
  NDJSON; adapters are discovered from their standard local directories.
- Replay dashboard: timeline with zoom/brush, playback from 0.25× to 8×,
  focus-follow mode that skips idle gaps and tracks the active tool, event and
  agent, tool waterfall and an event inspector with search and per-kind filters.
- Session overview with cost ranking, runtime/project grouping, token and tool
  statistics, and a two-session compare view with metric deltas.
- Multi-agent timelines: DSH subagent sessions are merged into the parent
  timeline with per-agent lanes, tools and token accounting.
- DSH plugin: sidebar entry and full-panel view, reusing the same API and
  renderers as the standalone UI.
- Dark, light and auto themes; keyboard-first navigation; one-time onboarding
  and a shortcut reference panel.
- Disk caches for decoded events and first-paint snapshots, plus a worker-based
  decoder for large sessions.
- CLI: `record`, `ingest`, `ui`, `overview`, `sessions`, `live`, `stats`,
  `replay`, `demo`, `adapters` and `cache`.
- Tests for the projector, adapters, caches, plugin host and client, plus CI
  running tests, type checking, a WCAG 2.1 AA contrast audit and a package smoke
  test.

### Known limitations

- OpenCode and Pi session formats are not supported yet.
- Sessions larger than 24 MB are loaded from an 8 MB tail window; subagent
  catalog entries outside that window are not merged.
- Claude Code sidechain events are not aggregated into separate agent lanes.
- Cost estimates require a local pricing file; unknown models are excluded from
  cost totals and flagged in the UI.
