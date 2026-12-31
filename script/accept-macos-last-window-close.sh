#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_BUNDLE="$ROOT_DIR/macos/.build/Agent Blackbox.app"
TEMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/agent-blackbox-window-close.XXXXXX")"
EVIDENCE_FILE="$TEMP_ROOT/lifecycle-evidence.txt"

if [[ ! -d "$APP_BUNDLE/Contents/Resources/AgentBlackbox" ]]; then
  printf 'Missing built app resources; run the local build-only task first: %s\n' "$APP_BUNDLE" >&2
  exit 1
fi

"$ROOT_DIR/script/verify-macos-app.sh" "$APP_BUNDLE"
mkdir -p "$TEMP_ROOT/cache" "$TEMP_ROOT/sessions"

swiftc -O \
  "$ROOT_DIR/macos/Sources/AgentBlackboxApp/AppLifecycleDelegate.swift" \
  "$ROOT_DIR/macos/Sources/AgentBlackboxApp/ServerProcess.swift" \
  "$ROOT_DIR/macos/Scripts/LastWindowCloseAcceptance.swift" \
  -o "$TEMP_ROOT/LastWindowCloseAcceptance"

SCRIPT_PID="$$"
HARNESS_PID=""
WATCHDOG_PID=""

cleanup() {
  if [[ -n "$WATCHDOG_PID" ]]; then
    kill "$WATCHDOG_PID" 2>/dev/null || true
  fi
  rm -rf "$TEMP_ROOT"
}
trap cleanup EXIT

handle_timeout() {
  printf 'AppKit acceptance exceeded 25 seconds; stopping only isolated harness PID %s.\n' "$HARNESS_PID" >&2
  if [[ -n "$HARNESS_PID" ]]; then
    kill -TERM "$HARNESS_PID" 2>/dev/null || true
    wait "$HARNESS_PID" 2>/dev/null || true
  fi
  if [[ -s "$EVIDENCE_FILE" ]]; then
    SIDECAR_PID="$(sed -n 's/^sidecarPID=//p' "$EVIDENCE_FILE")"
    for _ in {1..30}; do
      [[ ! "$SIDECAR_PID" =~ ^[0-9]+$ ]] || ! kill -0 "$SIDECAR_PID" 2>/dev/null && break
      sleep 0.1
    done
    if [[ "$SIDECAR_PID" =~ ^[0-9]+$ ]] && kill -0 "$SIDECAR_PID" 2>/dev/null; then
      printf 'Isolated sidecar PID %s did not exit after its parent harness stopped.\n' "$SIDECAR_PID" >&2
    fi
  fi
  exit 124
}
trap handle_timeout ALRM
(sleep 25; kill -ALRM "$SCRIPT_PID" 2>/dev/null || true) &
WATCHDOG_PID="$!"

"$TEMP_ROOT/LastWindowCloseAcceptance" \
  "$APP_BUNDLE/Contents/Resources/AgentBlackbox" \
  "$TEMP_ROOT/cache" \
  "$TEMP_ROOT/sessions" \
  "$EVIDENCE_FILE" &
HARNESS_PID="$!"

if wait "$HARNESS_PID"; then
  HARNESS_STATUS=0
else
  HARNESS_STATUS="$?"
fi

if [[ "$HARNESS_STATUS" -ne 0 ]]; then
  printf 'Isolated AppKit harness exited with status %s.\n' "$HARNESS_STATUS" >&2
  exit "$HARNESS_STATUS"
fi
if [[ ! -s "$EVIDENCE_FILE" ]]; then
  printf 'AppKit harness exited without lifecycle evidence.\n' >&2
  exit 1
fi

WINDOW_CLOSED=false
SHOULD_TERMINATE=false
DID_TERMINATE=false
INTERNAL_WATCHDOG=true
SIDECAR_PID=""
PORT=""
while IFS='=' read -r key value; do
  case "$key" in
    windowClosed) WINDOW_CLOSED="$value" ;;
    shouldTerminate) SHOULD_TERMINATE="$value" ;;
    didTerminate) DID_TERMINATE="$value" ;;
    watchdog) INTERNAL_WATCHDOG="$value" ;;
    sidecarPID) SIDECAR_PID="$value" ;;
    port) PORT="$value" ;;
  esac
done < "$EVIDENCE_FILE"

if [[ "$WINDOW_CLOSED" != true || "$SHOULD_TERMINATE" != true || "$DID_TERMINATE" != true || "$INTERNAL_WATCHDOG" != false ]]; then
  printf 'AppKit lifecycle evidence failed: windowClosed=%s shouldTerminate=%s didTerminate=%s watchdog=%s.\n' \
    "$WINDOW_CLOSED" "$SHOULD_TERMINATE" "$DID_TERMINATE" "$INTERNAL_WATCHDOG" >&2
  exit 1
fi
if [[ ! "$SIDECAR_PID" =~ ^[0-9]+$ || ! "$PORT" =~ ^[0-9]+$ ]]; then
  printf 'AppKit lifecycle evidence is missing sidecar process information.\n' >&2
  exit 1
fi
for _ in {1..50}; do
  ! kill -0 "$SIDECAR_PID" 2>/dev/null && break
  sleep 0.1
done
if kill -0 "$SIDECAR_PID" 2>/dev/null; then
  printf 'Sidecar PID %s still exists after last-window termination.\n' "$SIDECAR_PID" >&2
  exit 1
fi
if /usr/bin/curl --fail --silent --max-time 1 "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
  printf 'Sidecar health endpoint still responds after last-window termination.\n' >&2
  exit 1
fi

printf 'macOS last-window-close passed: visible last NSWindow closed, app requested termination, lifecycle shutdown ran, and sidecar PID %s plus its health endpoint exited. The isolated window used orderBack and did not activate the app.\n' "$SIDECAR_PID"
cleanup
trap - EXIT
WATCHDOG_PID=""
trap - ALRM
exit "$HARNESS_STATUS"
