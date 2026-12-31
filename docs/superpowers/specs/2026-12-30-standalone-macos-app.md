# Agent Blackbox 独立 macOS 应用规格

日期：2026-12-30

## 目标

构建可放入 `/Applications/Agent Blackbox.app` 的本地 macOS 应用，让用户不必打开 DSH NEXT 也能查看 agent-blackbox 的会话总览、回放和可靠性视图。应用复用现有 TypeScript/Node 服务和 Web UI，由 SwiftUI/AppKit 窗口承载 WKWebView；不把 Electron 引入 agent-blackbox。

应用默认只读扫描 DSH 会话目录。它不复制、修改、启动或重配置 DSH profile，不读取 DSH 的模型密钥或插件配置。目录优先级为应用显式选择、继承的 `DSH_SESSIONS_DIR`、继承的 `DSH_HOME/sessions`、只读解析 DSH NEXT 保存的 home、继承的 `DSH_DESKTOP_NEXT_HOME/sessions`，最后回退到 `~/.dsh/sessions`。DSH NEXT home 只从 `~/Library/Application Support/DSH NEXT/home/desktop-next-location.json` 的绝对路径 `home` 字段读取；`desktop-next-last-home.json` 是上次启动记录，不是当前选择。应用自身目录选择写到 `~/Library/Application Support/AgentBlackbox/settings.json`。

## 现状与约束

- 核心入口为 `bin/blackbox.js`，发布资源包含 `dist/`、`web/`、`fixtures/`；当前核心要求 Node.js `>=22.19`。
- `src/dsh-paths.ts` 默认扫描 `~/.dsh/sessions`，支持 `DSH_HOME` 和 `DSH_SESSIONS_DIR` 环境覆盖。Finder 启动的 app 不能依赖 shell rc 文件导出的变量；独立 app 额外只读读取 DSH NEXT 的 `desktop-next-location.json`，缺失或无效时再看 `DSH_DESKTOP_NEXT_HOME`。
- overview、event、snapshot 三类缓存现在默认写在 `~/.dsh/blackbox/`。独立 app 必须将它们重定向到 `~/Library/Caches/AgentBlackbox/`；DSH 路径不作为缓存、日志或应用设置的写入位置。
- 本地 HTTP 服务只绑定 `127.0.0.1`。桌面启动模式使用操作系统分配的空闲端口，Swift 外壳从服务进程取得真实 URL；关闭窗口时向 Node 子进程发送 SIGTERM 并等待退出。
- 当前开发机为 `x86_64`，已安装 Command Line Tools，但没有完整 Xcode；`xcodebuild` 不可用，且没有 Developer ID 代码签名身份。个人本机试装和公开自动更新分别验收。
- 截至本规格日期，npm `@deepseek-ai/dsh` 的 `latest`/`next` 是 `0.4.0-rc.2`，其 engine 为 `^24.22.3 || >=26.13.1`；这个 DSH CLI tarball 不是桌面 app。独立 app 不启动 DSH runtime，解析会话文件时只要求核心 Node engine。

## 架构

```text
Agent Blackbox.app (SwiftUI/AppKit)
  ├─ WKWebView → http://127.0.0.1:<ephemeral-port>
  └─ Process → bundled Node → agent-blackbox desktop-server entry
                           ├─ read-only DSH NEXT location pointer and selected sessions path
                           └─ write ~/Library/Caches/AgentBlackbox/*
```

Node runtime 与程序资源放在 `.app/Contents/Resources/`。应用先在本机 `x86_64` 构建和验收；如需给 Apple Silicon 用户分发，再为 `arm64` 构建并分别验证两种 runtime。桌面外壳管理 server 生命周期、窗口、菜单、深浅色模式和错误提示；会话计算与视图继续由现有核心实现。

## 数据与隐私要求

1. 会话源文件只读。验收前后比较源目录文件内容摘要、大小与修改时间，均不得改变。
2. app 的 overview、event、snapshot 缓存均在 app cache 目录；提供的清理操作只删 app 自己的缓存。
3. app 设置与日志只写在 app 的 Application Support/Logs 目录，不写进 DSH profile。
4. DSH NEXT 只读取 `desktop-next-location.json` 中的绝对 `home` 路径；pointer 必须是当前用户拥有的私有普通文件（不允许组/其他用户访问）、大小不超过 1 MiB、无符号链接，且目标 home 与其现有目录链均为真实目录。解析失败时回退到 `DSH_DESKTOP_NEXT_HOME`，再回退到 `~/.dsh`；绝不创建或写入 DSH home。不得读取 `desktop-next-last-home.json`、DSH provider 密钥、模型配置、插件配置或 token。
5. 外部浏览器自动打开关闭；WKWebView 使用 loopback 服务。应用不添加遥测或 agent/模型调用。
6. DSH 目录不可读时展示路径和 macOS 权限错误，不自动复制文件或修改权限。
7. 应用只负责本地会话观察和分析，不启动 agent、不登录账号、不管理 DSH runtime/profile。

## 安装与更新边界

本机开发阶段生成可运行的 `.app`，经本机测试后可复制到 `/Applications`。ad-hoc 签名只用于本地构建验收，不代表可向其他 Mac 安全分发。

自动更新放在独立发行阶段。候选为 Sparkle：固定 appcast 地址、发行经过签名的应用归档、验证更新签名，并保持更新私钥不进入仓库或构建产物。公开分发前必须具备 Developer ID 签名与公证流水线；没有签名身份和可用更新源时，应用显示“检查更新”不可用或隐藏，不伪称已支持自动更新。首阶段不配置任何外部更新源、不上传产物。

## 验收标准

- 从 Finder 启动 `.app` 后，在窗口内打开真实 agent-blackbox UI；不调用 DSH NEXT 或系统浏览器。
- 服务绑定 `127.0.0.1` 的动态空闲端口，多开实例不冲突；关闭窗口后 Node 进程退出且端口释放。
- DSH NEXT location pointer 合法时扫描其 `home/sessions`；缺失、非法、过大、符号链接或权限过宽时使用安全回退。测试用临时 DSH profile 和本机 DSH 会话都只读。自定义会话目录设置重启后保留。
- 三类缓存只出现在 `~/Library/Caches/AgentBlackbox`；清理 app cache 不删除 `~/.dsh` 下任何文件。
- 无会话时用打包演示样本显示可理解的空/演示状态；有会话时总览、会话回放、可靠性页可正常加载。
- 浅色/深色跟随系统；窄窗口没有水平溢出；可访问性标签可识别主要导航、错误和窗口控件。
- 在本机 x86_64 `.app` 上完成构建、启动、重启、退出和安装验收。自动更新另以签名更新包、有效/无效签名、网络中断、版本回退为门禁。

## 非目标

- 取代 DSH 的 agent runtime、模型配置、插件管理、账户登录或会话生成。
- 通过独立 app 编辑 DSH profile、补写会话或启动 agent。
- 以 npm CLI 包装器或 Electron 重新实现已有的本地 Web 界面。
- 在没有 Apple Developer ID 和已定更新源时承诺跨设备自动更新。
