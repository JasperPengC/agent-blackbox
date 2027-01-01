#!/usr/bin/env bash
set -euo pipefail

MODE="${1:-run}"
APP_NAME="Agent Blackbox"
EXECUTABLE_NAME="AgentBlackboxApp"
BUNDLE_ID="com.glowstorm.agentblackbox"
MIN_SYSTEM_VERSION="14.0"
INSTALL_PATH="/Applications/$APP_NAME.app"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_BUNDLE="$ROOT_DIR/macos/.build/$APP_NAME.app"
APP_CONTENTS="$APP_BUNDLE/Contents"
APP_MACOS="$APP_CONTENTS/MacOS"
APP_RESOURCES="$APP_CONTENTS/Resources"
APP_BINARY="$APP_MACOS/$EXECUTABLE_NAME"
PACKAGED_RESOURCES="$APP_RESOURCES/AgentBlackbox"

stop_existing_apps() {
  managed_pids() {
    local pid
    local command_line
    {
      pgrep -x "$EXECUTABLE_NAME" || true
      pgrep -f 'dist/desktop-server[.]js' || true
    } | sort -u | while IFS= read -r pid; do
      [[ -n "$pid" ]] || continue
      command_line="$(ps -o command= -p "$pid" 2>/dev/null || true)"
      case "$command_line" in
        "$ROOT_DIR/macos/.build/$APP_NAME.app/"*|"$INSTALL_PATH/"*) printf '%s\n' "$pid" ;;
      esac
    done
  }

  local pid
  while IFS= read -r pid; do
    [[ -n "$pid" ]] || continue
    kill -TERM "$pid" 2>/dev/null || true
  done < <(managed_pids)

  local attempt
  for attempt in {1..20}; do
    [[ -z "$(managed_pids)" ]] && return 0
    sleep 0.25
  done
  while IFS= read -r pid; do
    [[ -n "$pid" ]] || continue
    kill -KILL "$pid" 2>/dev/null || true
  done < <(managed_pids)
}

if [[ "$MODE" == "run" || "$MODE" == "--verify" || "$MODE" == "verify" || "$MODE" == "--install" || "$MODE" == "install" ]]; then
  stop_existing_apps
fi
npm --prefix "$ROOT_DIR" run build
swift build --package-path "$ROOT_DIR/macos" --configuration release --product "$EXECUTABLE_NAME"
BUILD_BIN="$(swift build --package-path "$ROOT_DIR/macos" --configuration release --show-bin-path)"
NODE_EXECUTABLE="$(command -v node)"
NODE_VERSION="$("$NODE_EXECUTABLE" --version)"
if ! "$NODE_EXECUTABLE" -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || (major === 22 && minor >= 19) ? 0 : 1)'; then
  printf 'Node.js %s is too old; this app needs Node.js >=22.19.\n' "$NODE_VERSION" >&2
  exit 1
fi
APP_ARCHS="$(lipo -archs "$BUILD_BIN/$EXECUTABLE_NAME")"
NODE_ARCHS="$(lipo -archs "$NODE_EXECUTABLE")"
MACHINE_ARCH="$(uname -m)"
if [[ " $APP_ARCHS " != *" $MACHINE_ARCH "* || " $NODE_ARCHS " != *" $MACHINE_ARCH "* ]]; then
  printf 'App and bundled Node must include this machine architecture (%s); app=%s node=%s.\n' "$MACHINE_ARCH" "$APP_ARCHS" "$NODE_ARCHS" >&2
  exit 1
fi

rm -rf "$APP_BUNDLE"
mkdir -p "$APP_MACOS" "$PACKAGED_RESOURCES/bin"
cp "$BUILD_BIN/$EXECUTABLE_NAME" "$APP_BINARY"
cp -L "$NODE_EXECUTABLE" "$PACKAGED_RESOURCES/node"
chmod 755 "$APP_BINARY" "$PACKAGED_RESOURCES/node"
cp -R "$ROOT_DIR/bin" "$ROOT_DIR/dist" "$ROOT_DIR/web" "$ROOT_DIR/fixtures" "$PACKAGED_RESOURCES/"
cp "$ROOT_DIR/package.json" "$PACKAGED_RESOURCES/package.json"

cat >"$APP_CONTENTS/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>$EXECUTABLE_NAME</string>
  <key>CFBundleIdentifier</key>
  <string>$BUNDLE_ID</string>
  <key>CFBundleName</key>
  <string>$APP_NAME</string>
  <key>CFBundleDisplayName</key>
  <string>$APP_NAME</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>LSMinimumSystemVersion</key>
  <string>$MIN_SYSTEM_VERSION</string>
  <key>NSPrincipalClass</key>
  <string>NSApplication</string>
</dict>
</plist>
PLIST

codesign --force --deep --sign - "$APP_BUNDLE"
"$ROOT_DIR/script/verify-macos-app.sh" "$APP_BUNDLE"

open_app() {
  /usr/bin/open -n "$APP_BUNDLE"
}

verify_running() {
  local app_pid=""
  local child_pid=""
  local address=""
  local port=""
  local attempt

  for attempt in {1..30}; do
    app_pid="$(pgrep -n -x "$EXECUTABLE_NAME" || true)"
    if [[ -n "$app_pid" ]]; then
      while IFS= read -r candidate; do
        [[ -n "$candidate" ]] || continue
        if [[ "$(ps -o ppid= -p "$candidate" | tr -d ' ')" == "$app_pid" ]]; then
          child_pid="$candidate"
          break
        fi
      done < <(pgrep -f "$PACKAGED_RESOURCES/dist/desktop-server.js" || true)
      if [[ -n "$child_pid" ]]; then break; fi
    fi
    sleep 0.5
  done

  [[ -n "$app_pid" ]] || { printf 'App process did not start.\n' >&2; return 1; }
  [[ -n "$child_pid" ]] || { printf 'Node sidecar did not start under the app.\n' >&2; return 1; }

  for attempt in {1..20}; do
    address="$(lsof -nP -a -p "$child_pid" -iTCP -sTCP:LISTEN 2>/dev/null | awk 'NR > 1 { print $9; exit }')"
    if [[ "$address" == 127.0.0.1:* ]]; then
      port="${address##*:}"
      if [[ "$port" =~ ^[0-9]+$ ]] && curl -fsS --max-time 2 "http://127.0.0.1:$port/api/health" | grep -q '"ok":true'; then
        printf '本机应用已启动：app pid=%s，Node sidecar pid=%s，loopback health=200。\n' "$app_pid" "$child_pid"
        return 0
      fi
    fi
    sleep 0.5
  done
  printf 'Node sidecar is running but its loopback health check failed.\n' >&2
  return 1
}

case "$MODE" in
  --build-only|build-only)
    printf '本地应用已构建并通过 bundle 校验，未启动或替换正在运行的应用：%s\n' "$APP_BUNDLE"
    ;;
  run)
    open_app
    ;;
  --debug|debug)
    lldb -- "$APP_BINARY"
    ;;
  --logs|logs)
    open_app
    /usr/bin/log stream --info --style compact --predicate "process == \"$EXECUTABLE_NAME\""
    ;;
  --telemetry|telemetry)
    open_app
    /usr/bin/log stream --info --style compact --predicate "subsystem == \"$BUNDLE_ID\""
    ;;
  --verify|verify)
    open_app
    verify_running
    ;;
  --install|install)
    if [[ -e "$INSTALL_PATH" ]]; then
      INSTALLED_BUNDLE_ID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$INSTALL_PATH/Contents/Info.plist" 2>/dev/null || true)"
      if [[ "$INSTALLED_BUNDLE_ID" != "$BUNDLE_ID" ]]; then
        printf '已有同名应用但 bundle id 不匹配，拒绝覆盖：%s\n' "$INSTALL_PATH" >&2
        exit 1
      fi
      rm -rf "$INSTALL_PATH"
    fi
    ditto "$APP_BUNDLE" "$INSTALL_PATH"
    "$ROOT_DIR/script/verify-macos-app.sh" "$INSTALL_PATH"
    /usr/bin/open -n "$INSTALL_PATH"
    APP_RESOURCES="$INSTALL_PATH/Contents/Resources"
    PACKAGED_RESOURCES="$APP_RESOURCES/AgentBlackbox"
    verify_running
    ;;
  *)
    printf 'usage: %s [run|--build-only|--debug|--logs|--telemetry|--verify|--install]\n' "$0" >&2
    exit 2
    ;;
esac
