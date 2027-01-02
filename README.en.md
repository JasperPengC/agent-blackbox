# agent-blackbox

<p align="center"><strong>A local flight recorder for AI coding sessions</strong></p>
<p align="center">Replay what an agent did, turn an observed issue into a redacted structural case, and compare what changes afterward.</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#standalone-macos-app-local-experimental-build">macOS app</a> ·
  <a href="#what-you-can-do">Features</a> ·
  <a href="#supported-sources">Supported sources</a> ·
  <a href="#dsh-plugin">DSH plugin</a> ·
  <a href="#privacy-and-limits">Privacy and limits</a>
</p>

<p align="center">
  <a href="README.md">中文</a> · English
</p>

<p align="center">
  <a href="https://github.com/JasperPengC/agent-blackbox/actions/workflows/ci.yml"><img src="https://github.com/JasperPengC/agent-blackbox/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://www.npmjs.com/package/agent-blackbox-core"><img src="https://img.shields.io/npm/v/agent-blackbox-core?color=cb3837" alt="npm version"></a>
  <img src="https://img.shields.io/badge/license-MIT-green" alt="MIT license">
  <img src="https://img.shields.io/badge/node-%E2%89%A522.19-339933" alt="Node.js 22.19 or later">
  <img src="https://img.shields.io/badge/runtime%20dependencies-0-blue" alt="Zero runtime dependencies">
</p>

<p align="center">
  <img src="docs/playback-dark.gif" alt="agent-blackbox replaying a session timeline, tool calls, and event details">
</p>
<p align="center"><sub>Synthetic multi-agent session · <a href="docs/playback-light.gif">Watch the light-theme recording</a> · <a href="docs/retry-evidence-dark.png">Retry evidence screenshot</a> · <a href="docs/reliability-patterns-dark.png">Reliability page screenshot</a> · <a href="docs/panel-layout-dark.png">Resizable panel screenshot</a></sub></p>

## Why Blackbox

When an AI coding agent finishes a task, its logs are usually spread across runtime-specific local files. Replaying a tool call, checking whether a command actually failed, or finding out if the same issue appeared again can mean digging through raw logs.

Blackbox turns those existing records into a replayable, inspectable event timeline. Follow a concrete event back to its session evidence, or review patterns across sessions. It does not take over your agent or guess at causes: when a return is recorded without a success/failure marker, it says **returned; outcome not recorded**. Incomplete reads show their coverage limits.

**Local sessions → recurring issue evidence → redacted regression cases → before/after comparisons**

**Use it to answer questions like:**

- What did the agent call, what came back, and where did the problem start?
- Which tool results failed, remain unknown, or are still pending? What activity followed a DSH retry?
- Did the same observable issue appear in other sessions? Did its recorded count change after an update?

## Quick start

Requires Node.js ≥ 22.19. Install the core CLI and local web UI:

~~~bash
npm install -g agent-blackbox-core
blackbox demo --ui
~~~

This opens a synthetic demo and does not call a model. To inspect your own sessions:

~~~bash
blackbox live
blackbox sessions
~~~

`live` follows the newest local session; `sessions` lists discovered sessions. You can open a historical session by ID prefix:

~~~bash
blackbox ui <session-id-prefix>
~~~

Prefer not to install globally?

~~~bash
npx agent-blackbox-core demo --ui
~~~

Install **agent-blackbox-core**; run it with the **blackbox** command.

## Standalone macOS app (local experimental build)

The repository includes a native macOS shell that opens the existing Blackbox UI in its own window. This is an experimental build for local use, not a Developer ID-signed and notarized release build for public distribution. It requires macOS 14 or later, a Swift toolchain, Node.js, and npm. From the repository root, run:

~~~bash
./script/build_and_run.sh --build-only
~~~

`--build-only` builds and verifies the repository's `.app` without launching it, stopping a preview, or replacing the copy in `/Applications`. `--verify` launches the build and checks the local service; `--install` copies it to `/Applications/Agent Blackbox.app` and launches it. Both `--verify` and `--install` first stop managed app instances; `--install` also replaces the bundle in `/Applications`. The embedded service listens on `127.0.0.1` only.

To check sidecar startup, shutdown, and port release without opening a second app window or stopping a running preview, run `--build-only` first, then:

~~~bash
bash script/accept-macos-lifecycle.sh
~~~

The check starts the packaged Node sidecar with temporary session and cache directories, verifies READY and health responses, invokes the app termination delegate, and confirms graceful shutdown and port release. It does not read real sessions or simulate a GUI window event.

To install it in Applications, run:

~~~bash
./script/build_and_run.sh --install
~~~

The app resolves the sessions directory in this order: an explicit in-app selection, inherited `DSH_SESSIONS_DIR`, inherited `DSH_HOME/sessions/`, the `sessions/` child of DSH NEXT's saved home, inherited `DSH_DESKTOP_NEXT_HOME/sessions/`, then `~/.dsh/sessions/`. It reads only the absolute `home` path from `~/Library/Application Support/DSH NEXT/home/desktop-next-location.json`; `DSH_DESKTOP_NEXT_HOME` is used only when that file is missing or invalid. DSH NEXT's `desktop-next-last-home.json` records the previous launch directory and is not the current directory setting; the app does not read it. Use **Change directory…** at the top of the window to select a `sessions/` directory or a DSH home directory, which resolves to its `sessions/` child. The choice is stored in `~/Library/Application Support/AgentBlackbox/settings.json`, outside the DSH tree. Finder launch does not load environment variables from shell configuration. App caches are written under `~/Library/Caches/AgentBlackbox/`, outside the DSH directory.

The app reads session records from the selected DSH sessions directory and the single DSH NEXT home-path pointer described above. The pointer must be a private regular file owned by the current user, and its absolute path must point to an existing real directory. The app does not read DSH provider credentials, model settings, plugin settings, pricing files, or other profile files, and it does not modify DSH NEXT settings, the DSH profile, sessions, or other DSH files. If the directory cannot be read, the window shows a recovery prompt to choose another directory. Automatic updates are not enabled: Developer ID signing, notarization, and an update feed are not ready. The ad-hoc signature used by the local script is for local experiments only.

The app can independently inspect and analyze existing sessions, but it does not launch agents, sign in to accounts, or manage the DSH runtime/profile; DSH remains responsible for those tasks.

## What you can do

### 1. Replay a session and find the exact event

The replay dashboard keeps session duration, per-call tool timings, and a zoomable timeline visible. The waterfall orders calls by time, and the event inspector searches and displays structured payloads. Drag the visible grips to resize the side panels and bottom timeline; the center stage fills the remaining space. On narrow screens, drag the open inspector drawer's left edge to resize it; on phone-width layouts, drag the metrics rail's bottom edge to change its height. Arrow keys fine-tune each size and Home restores its default. Preferences stay on the local device. On narrow screens, the session-comparison entry stays visible; open **Expand analysis** to reach token usage, blocking attribution, and session composition.

Successful results, failed results, returns without an outcome marker, and calls still waiting for a response are counted separately. Some Codex records keep tool output but omit the exit code; those calls are shown as **returned; outcome not recorded**, not counted as success or failure. Failure navigation follows event sequence numbers, so events with identical timestamps remain individually addressable.

In DSH sessions, the **Retries** tab shows scheduled, started, and subsequent-activity evidence for each retry, together with provider, delay, failure status, and session/turn/step context. It follows the replay position so future evidence stays hidden, and supports search.

<p align="center"><a href="docs/retry-evidence-dark.png"><img width="900" src="docs/retry-evidence-dark.png" alt="Scheduled, started, and subsequent activity evidence for a synthetic DSH retry"></a></p>
<p align="center"><sub>Synthetic DSH retry record; later activity is evidence only and does not mean the task succeeded.</sub></p>

### 2. See recurring issues and evidence coverage

The reliability page groups repeated tool failures, unknown results, and DSH retry record issues across local sessions, with scan coverage shown alongside them. Each pattern links back to its source-session evidence.

<p align="center"><a href="docs/reliability-patterns-dark.png"><img width="900" src="docs/reliability-patterns-dark.png" alt="Reliability scan page showing local coverage and a synthetic tool failure pattern"></a></p>
<p align="center"><sub>Synthetic single-session example · the page shows scan coverage and the local regression-comparison entry point.</sub></p>

“Not read” does not mean “did not happen.” Tail reads, truncated content, decoding issues, and DSH sources that cannot be read from byte zero through a stable EOF affect coverage. The UI shows those limits instead of presenting an incomplete scan as zero issues. After a DSH retry, only agent `assistant/attempt` and `assistant/message` events count as activity; explicitly marked internal telemetry, including hidden LLM request events, does not. A schema-validated `model/selection` records only a route choice for the next step, not a request or activity; provider/model values are omitted from the projection. Approval and image-offload events are projected only after relationship checks on a stable complete source. DSH catalog markers—including compaction lifecycle and prune, goal changes, subagent descriptors, team tasks, session-end seeds, delivery acknowledgements, and historical team roster/mailbox records—retain only event type and native seq after closed-schema validation. Nested objects use exact field allowlists, and one malformed row rejects the entire event type. A `compaction/prune` additionally requires its shadowed span to match the current surface and an immediately adjacent replace event to cite that span through its range and `sourceEventSeqs`. Projections omit sensitive targets, descriptions, identities, messages, and error payloads; they do not infer compaction, goal, task, or delivery outcomes. Unknown or relationship-incomplete raw events remain in opaque coverage. Production logs still lack a retry-positive session meeting the real-sample criteria; a controlled DSH sample does not replace that evidence. Later model activity does not mean the overall task succeeded.

As of the January 1, 2027 candidate acceptance run, the DSH-specific reliability scan fully read 101 local sessions in a worker: 101 full, 9,170 raw events, and zero opaque, truncated, decoder, or source-integrity issues. It took about 81 seconds on this machine. This dedicated scan does not change the fast-tail policy for ordinary session browsing, and it does not imply that sessions omitted by an all-runtime scan have been covered.

If a pattern does not occur in real sessions, that is not treated as proof that it was verified or fixed. Candidate acceptance records separate real-world coverage from fixed regression fixtures.

### 3. Turn findings into local regression checks

Capture a redacted classification case from a discovered session event, then verify Blackbox's classification offline:

~~~bash
blackbox case capture --file <session-file> --seq <blackbox-sequence> --out <case.json>
blackbox case verify <case.json>
~~~

You can also export anonymous snapshots and compare observed counts between versions or implementations:

~~~bash
blackbox reliability snapshot --out <before.json>
blackbox reliability snapshot --out <after.json>
blackbox reliability compare --before <before.json> --after <after.json> --same-session-set --fail-on-increase
~~~

A comparison reports count changes; it does not infer causes or automatically claim a fix. Anonymous snapshots do not contain session references, so the tool cannot verify that both snapshots cover the same sessions. Confirm this before comparing with `--same-session-set` (or check the matching box in the UI). `--fail-on-increase` exits with code 1 when coverage is complete and the session set has been confirmed, and code 2 when coverage is incomparable or the session set is unconfirmed.

Snapshot schemas must also be compatible. The current comparator uses schema v3 and rejects older schema v1/v2 snapshots; after upgrading, export a baseline and candidate with the same schema. Session-set confirmation cannot bypass schema or coverage gates.

## Supported sources

| Source | Local records | Support |
| --- | --- | --- |
| DeepSeek Harness (DSH) | `~/.dsh/sessions/`, Zstandard session files | Supported, with a standalone plugin; override with `DSH_SESSIONS_DIR` or set `DSH_HOME` to a directory containing `sessions/` |
| Claude Code | `~/.claude/projects/`, JSONL | Supported |
| Codex | `~/.codex/sessions/`, JSONL | Supported |
| ACP | Agent Client Protocol logs | Experimental |
| Blackbox NDJSON | Event streams from `record` / `ingest` | Supported |

Blackbox reads local records that runtimes already write; supported native sessions do not need an additional SDK. Adapter support describes compatibility, while each scan's report shows how much data it actually read.

## DSH plugin

If you primarily work in DSH, install Blackbox as a sidebar and main-panel plugin:

[![npm](https://img.shields.io/npm/v/dsh-agent-blackbox?label=npm&color=4f7cff)](https://www.npmjs.com/package/dsh-agent-blackbox)

~~~bash
dsh plugin --profile desktop add dsh-agent-blackbox
~~~

Restart DSH to open it from the sidebar. The plugin is released separately as **dsh-agent-blackbox**; the core CLI package is **agent-blackbox-core**. See the [plugin README](integrations/dsh-plugin/README.en.md) for runtime ranges and per-version acceptance status, along with the [plugin repository](https://github.com/JasperPengC/dsh-agent-blackbox) or [plugin market](https://dsh-plugin.org/plugins/jasperpengc/dsh-agent-blackbox).

## Privacy and limits

- Reads local session files without modifying source logs; no network requests, telemetry, or account required.
- Redacted cases exclude session paths, session IDs, message content, and tool arguments. Offline verification does not run an agent or model.
- Anonymous snapshots keep stable pattern fingerprints, allowlisted fields, counts, and coverage. Snapshots selected in the UI are read locally in your browser.
- Cache and local pricing data live under `~/.dsh/blackbox/`; run `blackbox cache --clear` to clear the cache.
- Native sessions over 24 MB default to the last 8 MB. Request a full read in the UI; unread ranges are never treated as zero issues.
- OpenCode and Pi session formats are not supported yet; Claude Code sidechains are not aggregated into separate agent lanes.

## Development and project docs

Try it from source:

~~~bash
git clone https://github.com/JasperPengC/agent-blackbox.git
cd agent-blackbox
npm install
npm run demo:ui
~~~

More information:

- [v0.2.1 core release notes](docs/releases/v0.2.1.md)
- [Local evidence-to-regression acceptance record](docs/acceptance/evidence-regression/acceptance.md)
- [Changelog](CHANGELOG.en.md)
- [Contributing](CONTRIBUTING.md) · [Security policy](SECURITY.md)
- [Standalone DSH plugin](https://github.com/JasperPengC/dsh-agent-blackbox)

**[MIT License](LICENSE)** · Issues and pull requests are welcome.
