#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf 'macOS 应用验收失败：%s\n' "$1" >&2
  exit 1
}

if [[ $# -ne 1 ]]; then
  printf '用法：%s <app-path>\n' "${0##*/}" >&2
  exit 2
fi

APP_BUNDLE="$1"
INFO_PLIST="$APP_BUNDLE/Contents/Info.plist"
RESOURCES="$APP_BUNDLE/Contents/Resources/AgentBlackbox"

[[ -d "$APP_BUNDLE" ]] || fail '找不到应用 bundle。'
[[ -f "$INFO_PLIST" ]] || fail '缺少 Contents/Info.plist。'

PLIST_BUDDY='/usr/libexec/PlistBuddy'
[[ -x "$PLIST_BUDDY" ]] || fail '系统缺少 PlistBuddy，无法读取应用元数据。'

plist_value() {
  "$PLIST_BUDDY" -c "Print :$1" "$INFO_PLIST" 2>/dev/null || true
}

EXECUTABLE_NAME="$(plist_value CFBundleExecutable)"
[[ -n "$EXECUTABLE_NAME" && "$EXECUTABLE_NAME" != */* ]] || fail 'Info.plist 的 CFBundleExecutable 缺失或无效。'
[[ "$(plist_value CFBundlePackageType)" == 'APPL' ]] || fail 'Info.plist 未声明 APPL bundle 类型。'
[[ -n "$(plist_value CFBundleIdentifier)" ]] || fail 'Info.plist 缺少 CFBundleIdentifier。'
[[ -n "$(plist_value LSMinimumSystemVersion)" ]] || fail 'Info.plist 缺少最低 macOS 版本。'
if "$PLIST_BUDDY" -c 'Print :SUFeedURL' "$INFO_PLIST" >/dev/null 2>&1; then
  fail '本机实验版不应配置 Sparkle 更新源。'
fi

APP_EXECUTABLE="$APP_BUNDLE/Contents/MacOS/$EXECUTABLE_NAME"
[[ -x "$APP_EXECUTABLE" ]] || fail 'Info.plist 指定的应用可执行文件缺失或不可执行。'

MACHINE_ARCH="$(uname -m)"
has_architecture() {
  local binary="$1"
  local architectures
  architectures="$(lipo -archs "$binary" 2>/dev/null)" || return 1
  [[ " $architectures " == *" $MACHINE_ARCH "* ]]
}

command -v lipo >/dev/null 2>&1 || fail '系统缺少 lipo，无法验证应用架构。'
has_architecture "$APP_EXECUTABLE" || fail "应用可执行文件不包含当前架构 $MACHINE_ARCH。"

NODE_EXECUTABLE="$RESOURCES/node"
[[ -x "$NODE_EXECUTABLE" ]] || fail '缺少随包 Node runtime，或 runtime 不可执行。'
has_architecture "$NODE_EXECUTABLE" || fail "随包 Node runtime 不包含当前架构 $MACHINE_ARCH。"

NODE_VERSION="$("$NODE_EXECUTABLE" --version 2>/dev/null)" || fail '随包 Node runtime 无法启动。'
[[ "$NODE_VERSION" =~ ^v([0-9]+)\.([0-9]+)\.([0-9]+)$ ]] || fail '无法识别随包 Node runtime 的版本。'
NODE_MAJOR="${BASH_REMATCH[1]}"
NODE_MINOR="${BASH_REMATCH[2]}"
NODE_PATCH="${BASH_REMATCH[3]}"
PACKAGE_JSON="$RESOURCES/package.json"
[[ -f "$PACKAGE_JSON" ]] || fail '缺少核心包 package.json，无法读取 Node engine 要求。'
NODE_ENGINE="$("$NODE_EXECUTABLE" -e 'const pkg = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")); process.stdout.write(pkg.engines?.node ?? "")' "$PACKAGE_JSON" 2>/dev/null)" || fail '无法读取核心包 Node engine 要求。'
[[ "$NODE_ENGINE" =~ ^\>=([0-9]+)\.([0-9]+)(\.([0-9]+))?$ ]] || fail '核心包 Node engine 不是当前验收脚本支持的 >=major.minor[.patch] 格式。'
REQUIRED_MAJOR="${BASH_REMATCH[1]}"
REQUIRED_MINOR="${BASH_REMATCH[2]}"
REQUIRED_PATCH="${BASH_REMATCH[4]:-0}"
if (( NODE_MAJOR < REQUIRED_MAJOR ||
  (NODE_MAJOR == REQUIRED_MAJOR && NODE_MINOR < REQUIRED_MINOR) ||
  (NODE_MAJOR == REQUIRED_MAJOR && NODE_MINOR == REQUIRED_MINOR && NODE_PATCH < REQUIRED_PATCH) )); then
  fail "随包 Node runtime $NODE_VERSION 低于核心包要求的 $NODE_ENGINE。"
fi

[[ -f "$RESOURCES/dist/desktop-server.js" ]] || fail '缺少编译后的桌面服务入口。'
[[ -f "$RESOURCES/web/overview.html" ]] || fail '缺少会话总览页面资源。'
[[ -f "$RESOURCES/fixtures/mission-demo.ndjson" ]] || fail '缺少内置演示会话资源。'

if ! codesign --verify --deep --strict "$APP_BUNDLE" >/dev/null 2>&1; then
  fail '应用代码签名校验失败；本机 ad-hoc 签名或 Developer ID 签名都应通过此检查。'
fi

printf 'macOS 应用验收通过：bundle、架构 %s、Node %s、桌面入口、总览资源、演示 fixture 与代码签名均有效。\n' \
  "$MACHINE_ARCH" "$NODE_VERSION"
