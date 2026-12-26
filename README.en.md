# agent-blackbox

[中文](README.md) · English

Flight recorder for AI coding agents: reads the session logs that runtimes already
write locally and rebuilds them into a replayable, inspectable, comparable event
timeline. Everything runs on your machine — no network requests, no telemetry.

[![CI](https://github.com/JasperPengC/agent-blackbox/actions/workflows/ci.yml/badge.svg)](https://github.com/JasperPengC/agent-blackbox/actions/workflows/ci.yml)
![license](https://img.shields.io/badge/license-MIT-green)
![node](https://img.shields.io/badge/node-%E2%89%A522.19-339933)
![runtime deps](https://img.shields.io/badge/runtime%20dependencies-0-blue)

![Panel replay: timeline, tool waterfall and event inspector](docs/playback-dark.gif)

<sub>Dark theme · 4× playback · synthetic session · [light recording](docs/playback-light.gif) · slow connection? [open the static screenshot](docs/light.png)</sub>

The core version is **v0.2.1**, published to npm as **`agent-blackbox-core`**. See the
[v0.2.0 acceptance record](docs/releases/v0.2.0-acceptance.md) for behavior,
reproduction commands and evidence. The DSH plugin releases from its own repository.

## Features

**Replay**
- Timeline zoom, brush selection, 0.25×–8× playback; focus-follow skips idle gaps
  and tracks the current tool, event and agent
- Tool waterfall (sized by duration) and event inspector (search, kind filters,
  full payload)
- Events and tools are revealed as playback advances instead of filling the whole
  window at once
- Separate counts for successful, failed and unknown tool results, plus calls awaiting
  results; first/previous/next failure navigation opens the matching event details
- Parse diagnostics distinguish discarded lines, salvaged raw events and truncation,
  with an explicit full-file or tail-window reading scope
- DSH retry diagnostics show model-request scheduling, start, recorded failure evidence
  and subsequent model activity, with links to each source event; later activity does
  not mean the task succeeded

**Analysis**
- Session overview: events, duration, tool success rate, tokens, cost ranking
- Two-session compare: metric deltas, tool mix, slowest calls
- Multi-agent: DSH subagent sessions are merged into the parent timeline with
  their own lanes and token attribution

**Product details**
- Multiple runtimes, dark/light themes, keyboard-first, WCAG 2.1 AA contrast audit
- Zero runtime dependencies (Node built-ins only)

![Session overview with cost ranking](docs/overview.png)
![Compare two sessions](docs/compare.png)

## Supported runtimes

| Runtime | Source | Status |
| --- | --- | --- |
| DeepSeek Harness (DSH) | `~/.dsh/sessions/` (`.zstd`) | stable |
| Claude Code | `~/.claude/projects/` (`.jsonl`) | stable |
| Codex | `~/.codex/sessions/` (`.jsonl`) | stable |
| ACP | agent-client-protocol logs | experimental |
| Recorded NDJSON | `blackbox record` output | stable |

## Quick start

Requires Node.js ≥ 22.19. Install the core tool from npm:

```bash
npm install -g agent-blackbox-core
blackbox demo --ui
```

Or run `npx agent-blackbox-core demo --ui`. The unqualified npm name `agent-blackbox`
belongs to a different project. Both expose `blackbox`; use the full npm package name
when using both tools.

Inside the DSH plugin, the dashboard, overview and comparison follow the host theme
immediately without inheriting a standalone page's saved manual theme.

Or run from source using Node's type stripping, without a manual build step:

```bash
git clone https://github.com/JasperPengC/agent-blackbox.git
cd agent-blackbox
npm install

npm run demo:ui              # synthetic demo in the browser
npm run demo                 # synthetic demo in the terminal
node src/cli.ts sessions     # list discovered sessions
node src/cli.ts ui <file>    # open a session
node src/cli.ts live         # follow the newest session
node src/cli.ts overview     # terminal cost ranking
node src/cli.ts stats fixtures/reliability-demo.ndjson # result states and parse issues
```

## v0.2.0: trustworthy statistics and failure inspection

- Only `tool.result.data.ok: true` / `false` means explicit success / failure; a
  missing or mistyped value is unknown. Codex uses structured errors, exit codes or
  standard execution-result headers; the word `error` in ordinary output is not
  failure evidence. Calls without a result are counted as awaiting results.
  Success rate is successes / (successes + failures), excluding unknown and pending results.
  Calls and results pair by `session` / `call`; different sessions may reuse call IDs.
  Tool spans include `session`, and CLI/API pending counts use projected open calls.
- Cost depends on local pricing. An unpriced side of a comparison displays “未知”
  (unknown); if either side lacks pricing, no cost delta or percentage is computed
  (`deltas.cost` is `null` in the API). A priced, genuinely zero cost remains comparable.
- `/api/meta` exposes `coverage: full | tail`, describing only the file bytes read,
  and `diagnostics`: `skippedLines`, `salvagedLines`, `rawEvents`, `truncatedEvents`
  and up to 20 `issues` with file-relative line numbers. NDJSON append diagnostics
  accumulate; incomplete lines are deferred until a newline and repeated reads do
  not double-count. Native adapters leave discarded/salvaged counts as `null` and
  display “行损失未计量” (line loss unmeasured). Reading a full file does not guarantee
  all upstream information survived. Truncated raw content is marked, warnings allow
  valid events to replay, and switching sessions clears old diagnostics.
- The transport bar and details drawer offer first/previous/next failure buttons,
  ordered by `seq`, for `error` events and explicit `ok:false` tool results only.
  Unknown results are excluded. Failures sharing a timestamp can be visited individually;
  navigation pauses playback and opens details, does not wrap at boundaries, and supports
  Tab/Enter with unavailable buttons disabled.
  While paused with following disabled, live appends still update statistics at the
  current time and retain selected failure details; native rebuilds clear old cursors.
- `GET /api/failures?direction=first` returns `{ count, index, event }` with a zero-based
  `index`. `direction=next&seq=4` and `direction=previous&seq=5` search strictly after/before
  that sequence. No target returns `index: null, event: null`. Invalid directions,
  unsafe or non-integer/negative sequences, and next/previous without `seq` return 400.
  The endpoint accepts the same `file` / `full=1` parameters as `/api/meta`; clients
  do not need to download every event payload.
- The event envelope remains schema v1 with **19 event kinds**. DSH retry phases retain
  their source sequence, turn and step; missing or ambiguous evidence is identified.
  NDJSON query `seq`
  values are consecutive safe integers starting at 0, assigned in file admission order.
  Cold reads and live appends agree; source sequence values and gaps do not affect them.
  Blank, discarded and incomplete lines do not consume a sequence. When query `seq`
  differs from the source, optional `sourceSeq` preserves the source sequence; a salvaged
  line without a valid source sequence uses `null`. Source files remain read-only.

![Result states, parse diagnostics and failure navigation (dark)](docs/reliability-dark.png)

[Light](docs/reliability-light.png) · [Narrow dark](docs/reliability-narrow.png) · [Narrow light](docs/reliability-narrow-light.png) ·
[Failure details](docs/reliability-failure.png) · [Unknown cost comparison](docs/reliability-compare.png)

## Local evidence-to-regression loop

The reliability page groups repeated tool failures, unknown results, and DSH retry record issues across locally discovered DSH, Claude Code, and Codex sessions. It reports scan coverage and observable structured records without inferring causes or claiming a fix.

```bash
# Export a redacted classification case from a discovered local session
blackbox case capture --file <session-file> --seq <blackbox-sequence> --out <case.json>
blackbox case verify <case.json>

# Save anonymous snapshots and compare observed counts
blackbox reliability snapshot --out <before.json>
blackbox reliability snapshot --out <after.json>
blackbox reliability compare --before <before.json> --after <after.json> --fail-on-increase
```

A case checks Blackbox's classification of saved structural events; it excludes session content, arguments, and paths and never runs a model or upstream command. Anonymous snapshots retain only pattern fingerprints, allowlisted dimensions, and coverage. Comparisons describe count changes only. Snapshot files selected in the page are read locally in the browser and are not uploaded. `--fail-on-increase` exits with code 2 when coverage cannot be compared.

See the [local acceptance record](docs/acceptance/evidence-regression/acceptance.md) for verification gates.

## DSH plugin

[![npm](https://img.shields.io/npm/v/dsh-agent-blackbox?label=npm&color=4f7cff)](https://www.npmjs.com/package/dsh-agent-blackbox)

```bash
dsh plugin --profile desktop add dsh-agent-blackbox
```

After restarting DSH, *Blackbox* appears in the sidebar and as a full panel. It can
also be installed from *Settings → Plugin market* by searching `agent-blackbox`
([listing](https://dsh-plugin.org/plugins/jasperpengc/dsh-agent-blackbox)). It is
listed in the dshmarket catalog as well
([awesome-dsh-plugin.com](https://awesome-dsh-plugin.com/p/JasperPengC/dsh-agent-blackbox/)).
The plugin is developed and released from
[dsh-agent-blackbox](https://github.com/JasperPengC/dsh-agent-blackbox).

## How it works

- **Event sourcing**: state at any time is a fold over the prefix of events;
  checkpoints make seeking independent of the event count
- **Adapters**: DSH / Claude Code / Codex / ACP / NDJSON → one event model (19 kinds)
- **Indexing**: checkpoint at intervals and cache on disk; NDJSON appends incrementally,
  native session changes trigger decoding and index rebuilding; HTTP API plus a plain-JS renderer

## Performance

The table retains v0.1.0 samples from an Intel Mac (Core i7-10700 @ 2.90 GHz,
macOS 14.8.9), Node 24.18 and Chrome 155, using synthetic fixtures and a 47 MB session.
See the [acceptance record](docs/releases/v0.2.0-acceptance.md) for v0.2.0 baseline and
final samples from the same machine; a single sample does not imply general improvement.

| Metric | Value |
| --- | --- |
| First contentful paint | 104–108 ms |
| First data (warm cache) | 225–315 ms |
| First data (cold, 47 MB session) | 2.0–2.4 s |
| Frame time during replay | 17 ms median / 17 ms p95 |
| Index build, 100k events | 129–132 ms |
| Seek (checkpoints enabled) | 80 µs median, 145 µs p95, 323 µs max |
| Seek from scratch | 20.6–21.8 ms |

`npm run bench` reproduces the index/seek numbers; `npm run perf` measures first paint.

## Data and privacy

- Reads session files in read-only mode
- No network calls, no telemetry, no accounts
- Caches and pricing live under `~/.dsh/blackbox/`; `blackbox cache --clear` clears them
- Cost estimates need a local `pricing.json`; models without a price are excluded
  from totals and flagged in the UI

## Limitations

- OpenCode and Pi session formats are not supported yet
- Native sessions larger than 24 MB default to an 8 MB tail window; use “加载全部”
  (load all) or `full=1` for the full file. Subagent catalog entries outside the tail
  window are not merged; byte-reading scope is distinct from upstream information retention
- Native session changes decode the selected file range and rebuild its index,
  closing stale event details. An in-place rewrite that leaves event count, duration,
  failure count and diagnostics unchanged needs a manual page refresh
- Claude Code sidechain events are not aggregated into separate agent lanes
- The plugin is tested with DSH; other editors can use the standalone server

## Related repositories

- [dsh-agent-blackbox](https://github.com/JasperPengC/dsh-agent-blackbox) — DSH plugin
  (npm `dsh-agent-blackbox`)

## Contributing

Issues and pull requests are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).
Security reports: [SECURITY.md](SECURITY.md).

## Community

Promoted in the [LINUX DO](https://linux.do) community.

## License

MIT — see [LICENSE](LICENSE).
