# agent-blackbox

<p align="center"><strong>A local flight recorder for AI coding sessions</strong></p>
<p align="center">Replay what an agent did, turn an observed issue into a redacted structural case, and compare what changes afterward.</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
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
<p align="center"><sub>Synthetic session demo · <a href="docs/playback-light.gif">Watch the light-theme recording</a> · <a href="docs/light.png">Open a static screenshot</a></sub></p>

## Why Blackbox

When an AI coding agent finishes a task, its logs are usually spread across runtime-specific local files. Replaying a tool call, checking whether a command actually failed, or finding out if the same issue appeared again can mean digging through raw logs.

Blackbox turns those existing records into a replayable, inspectable event timeline. Follow a concrete event back to its session evidence, or review patterns across sessions. It does not take over your agent or guess at causes: unknown results stay unknown, and incomplete reads show their coverage limits.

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

## What you can do

### 1. Replay a session and find the exact event

The replay dashboard keeps session duration, per-call tool timings, and a zoomable timeline visible. The waterfall orders calls by time, and the event inspector searches and displays structured payloads. On narrow screens, the session-comparison entry stays visible; open **Expand analysis** to reach token usage, blocking attribution, and session composition.

Explicit success, explicit failure, unknown results, and calls still waiting for a response are counted separately. Failure navigation follows event sequence numbers, so events with identical timestamps remain individually addressable.

In DSH sessions, the **Retries** tab shows scheduled, started, and subsequent-activity evidence for each retry, together with provider, delay, failure status, and session/turn/step context. It follows the replay position so future evidence stays hidden, and supports search.

### 2. See recurring issues and evidence coverage

The reliability page groups repeated tool failures, unknown results, and DSH retry record issues across local sessions, with scan coverage shown alongside them. Each pattern links back to its source-session evidence.

“Not read” does not mean “did not happen.” Tail reads, truncated content, and decoding issues in large sessions affect coverage. The UI shows those limits instead of presenting an incomplete scan as zero issues. After a DSH retry, only agent `assistant/attempt` and `assistant/message` events count as activity; explicitly marked internal telemetry, including hidden LLM request events, does not. Later model activity also does not mean the overall task succeeded.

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

Snapshot schemas must also be compatible. The current comparator rejects older schema v1 snapshots; after upgrading, export a baseline and candidate with the same schema. Session-set confirmation cannot bypass schema or coverage gates.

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
