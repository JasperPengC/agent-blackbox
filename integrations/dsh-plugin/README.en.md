# dsh-agent-blackbox · DSH plugin

[![npm](https://img.shields.io/npm/v/dsh-agent-blackbox?label=npm&color=4f7cff)](https://www.npmjs.com/package/dsh-agent-blackbox)

Puts the [agent-blackbox](https://github.com/JasperPengC/agent-blackbox) dashboard
inside DeepSeek Harness: a sidebar entry and a full-size panel with live session
monitoring, replay and a cross-session cost overview. No extra process, no extra
port.

## Install (npm, recommended)

```bash
dsh plugin --profile desktop add dsh-agent-blackbox
```

Restart DSH, then open *Blackbox* from the sidebar. You can also install it from
*Plugins → Add plugin* by entering the package name, then refresh the page.

## Install from a checkout (development)

```bash
# from the agent-blackbox repository root
npm run plugin:install
npm run plugin:uninstall
```

The script links this directory into the DSH profile and enables the bundle.

## What you get

- **Live**: sessions that are still being written refresh incrementally
- **Replay**: timeline zoom and brush, tool waterfall, event inspector; events and
  tools are revealed as playback advances
- **Attribution**: per-agent tools, tokens, cost and blocking relationships
- **Overview**: cost ranking across sessions, grouped by runtime and project

## How it works

The plugin mounts the core HTTP router under the host's own web server at
`/blackbox`, so the panel is same-origin with DSH and needs no extra port. The
published package bundles the compiled core (`core/`) and renderer (`web/`), so
`dsh plugin add` is enough — a separate agent-blackbox install is not required.

Everything is local: the plugin only reads local session files and makes no
network requests.

The reliability page reports unread tails, decoder issues, and unknown raw
coverage. Approval and image-offload events are projected only after relationship
checks on a stable complete source. Deprecated DSH team roster/mailbox records
retain only a redacted type and native seq; member data and message bodies are
discarded, and delivery is never inferred. Other unknown events remain in opaque
coverage instead of being presented as “no issues.”

## Requirements

- DSH runtime `>=0.2.0-rc.2 <0.3.0-0`, `0.3.0-rc.3`, or `0.4.0-rc.2` (matches the package manifest)
- DSH NEXT `2.0.29-next` (runtime `0.3.0-rc.3`) was tested in the DSH desktop host. As checked on 2026-12-31, the official npm registry lists `0.4.0-rc.2` as both `latest` and `next`, and `0.4.1-alpha.1` as `alpha`. The alpha package's approval outcome and image-offload projection schemas are byte-for-byte identical to the corresponding RC2 official package sources; local adapter positive and negative tests cover those schemas, but the alpha desktop host is outside this acceptance. Under Node `24.22.3`, the isolated official Web profile installed the local plugin tarball; the unauthenticated route returned 401, token exchange returned 303, and the authenticated home and Blackbox reliability route returned 200. Chromium rendered the bundled fixture's session metrics, tool waterfall, analysis, comparison entry, and timeline at 1280×720. In the isolated DSH `0.4.0-rc.2` desktop host, a retry-positive session written by the DSH runtime displayed 1/1 retry card, and the plugin followed host light/dark theme changes. A separate synthetic demo session with four tool calls showed a non-empty waterfall and timeline. A dynamic local Codex session retained a non-empty waterfall and timeline at about 526 CSS px, with no page-level horizontal overflow; it was changing during the check, not a controlled fixture. Production logs still have no real retry-positive sample.
- The plugin itself requires Node.js `>=22.19`; a DSH `0.4.0-rc.2` host additionally requires `^24.22.3 || >=26.13.1`

## Known limitations

- Sessions larger than 24 MB are loaded from an 8 MB tail window
- Cost estimates need a local pricing file; models without a price are excluded
- Restart DSH after upgrading the plugin

## Links

- Main repository and full documentation: https://github.com/JasperPengC/agent-blackbox
- Issues: https://github.com/JasperPengC/agent-blackbox/issues
