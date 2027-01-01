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

## DSH compatibility and acceptance

- **Declared range:** The package declares `engines.dsh: >=0.2.0-rc.2` with no upper bound and an optional `peerDependencies: *`; the DSH runtime comes from the host and should not be fetched from npm during installation. DSH prioritizes `engines.dsh` for host-version checks and evaluates prereleases. This declaration sets an installation floor; it does not mean every future DSH version has passed hands-on testing, and host API changes may still require an adapter update.
- **Per-version evidence:** DSH NEXT `2.0.29-next` (runtime `0.3.0-rc.3`) was tested in the desktop host. As checked on 2027-01-01, the official npm registry lists `0.4.0-rc.2` as both `latest` and `next`, and `0.4.1-alpha.1` as `alpha`. Under Node `24.22.3`, an isolated official alpha Web profile installed the standalone plugin tarball; its sidebar entry, Blackbox panel, and reliability route loaded. After switching the host from light to dark, the panel still reported “Follow host” and switched with it. The alpha desktop host has not had a separate desktop-instance acceptance. The RC2 desktop host passed a runtime-written retry-positive card (1/1), host-theme following, and a non-empty waterfall and timeline at about 526 CSS px; the changing narrow-window session was not a controlled fixture. Production logs still have no real retry-positive sample.
- The plugin itself requires Node.js `>=22.19`; DSH `0.4.0-rc.2` and `0.4.1-alpha.1` hosts require `^24.22.3 || >=26.13.1`

## Known limitations

- Sessions larger than 24 MB are loaded from an 8 MB tail window
- Cost estimates need a local pricing file; models without a price are excluded
- Restart DSH after upgrading the plugin

## Links

- Main repository and full documentation: https://github.com/JasperPengC/agent-blackbox
- Issues: https://github.com/JasperPengC/agent-blackbox/issues
