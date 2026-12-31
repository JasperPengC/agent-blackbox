#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_BUNDLE="$ROOT_DIR/macos/.build/Agent Blackbox.app"
TEMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/agent-blackbox-lifecycle.XXXXXX")"
trap 'rm -rf "$TEMP_ROOT"' EXIT

"$ROOT_DIR/script/verify-macos-app.sh" "$APP_BUNDLE"
mkdir -p "$TEMP_ROOT/cache" "$TEMP_ROOT/sessions"
swiftc -O \
  "$ROOT_DIR/macos/Sources/AgentBlackboxApp/AppLifecycleDelegate.swift" \
  "$ROOT_DIR/macos/Sources/AgentBlackboxApp/ServerProcess.swift" \
  "$ROOT_DIR/macos/Scripts/ServerProcessAcceptance.swift" \
  -o "$TEMP_ROOT/ServerProcessAcceptance"
"$TEMP_ROOT/ServerProcessAcceptance" \
  "$APP_BUNDLE/Contents/Resources/AgentBlackbox" \
  "$TEMP_ROOT/cache" \
  "$TEMP_ROOT/sessions"
