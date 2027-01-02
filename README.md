# agent-blackbox

<p align="center"><strong>AI 编程会话的本地飞行记录仪</strong></p>
<p align="center">回看 agent 做了什么，定位问题发生在哪里，把观察到的问题保存成脱敏结构用例，再比较之后的变化。</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="#macos-独立应用本机实验版">macOS 应用</a> ·
  <a href="#你可以用它做什么">功能</a> ·
  <a href="#支持的数据源">支持范围</a> ·
  <a href="#dsh-插件">DSH 插件</a> ·
  <a href="#隐私与限制">隐私与限制</a>
</p>

<p align="center">
  <a href="README.en.md">English</a> · 中文
</p>

<p align="center">
  <a href="https://github.com/JasperPengC/agent-blackbox/actions/workflows/ci.yml"><img src="https://github.com/JasperPengC/agent-blackbox/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://www.npmjs.com/package/agent-blackbox-core"><img src="https://img.shields.io/npm/v/agent-blackbox-core?color=cb3837" alt="npm version"></a>
  <img src="https://img.shields.io/badge/license-MIT-green" alt="MIT license">
  <img src="https://img.shields.io/badge/node-%E2%89%A522.19-339933" alt="Node.js 22.19 or later">
  <img src="https://img.shields.io/badge/runtime%20dependencies-0-blue" alt="Zero runtime dependencies">
</p>

<p align="center">
  <img src="docs/playback-dark.gif" alt="agent-blackbox 回放会话时间线、工具调用与事件详情">
</p>
<p align="center"><sub>合成多 agent 会话 · <a href="docs/playback-light.gif">查看亮色录屏</a> · <a href="docs/retry-evidence-dark.png">重试证据截图</a> · <a href="docs/reliability-patterns-dark.png">可靠性页面截图</a> · <a href="docs/panel-layout-dark.png">可调整面板截图</a></sub></p>

## 为什么需要 Blackbox

AI 编程 agent 结束一个任务后，日志往往散落在不同 runtime 的本地目录里。要复盘一次调用、确认工具到底成功还是失败，或者判断同类问题是否反复出现，通常得在原始日志中来回翻找。

Blackbox 把这些已有会话记录整理成可回放、可检查的事件时间线。你可以从一条具体事件看完整上下文，也可以跨会话查看重复模式。它不需要接管 agent，也不替你猜测原因：返回内容已记录但没有成败标记时，会显示“已返回（成败未记录）”；证据不完整时会标出覆盖边界。

**本地会话 → 重复问题证据 → 脱敏回归用例 → 前后变化对比**

**它适合想回答这些问题的人：**

- 这次 agent 具体调用了什么，工具结果是什么，问题从哪个事件开始？
- 失败、等待和未知结果分别有多少？这条 DSH 重试后记录到了什么活动？
- 这个问题是否在多个会话中再次出现？修改后，记录到的次数有没有变化？

## 快速开始

需要 Node.js ≥ 22.19。安装核心 CLI 和本地 Web 界面：

~~~bash
npm install -g agent-blackbox-core
blackbox demo --ui
~~~

这会打开合成示例，不会调用模型。想看自己的会话：

~~~bash
blackbox live
blackbox sessions
~~~

`live` 跟随最近的本机会话；`sessions` 列出已发现会话。也可以用会话 ID 前缀打开历史记录：

~~~bash
blackbox ui <会话ID前缀>
~~~

不想全局安装时：

~~~bash
npx agent-blackbox-core demo --ui
~~~

npm 安装包名是 **agent-blackbox-core**，安装后运行 **blackbox** 命令。

## macOS 独立应用（本机实验版）

仓库包含一个原生 macOS 外壳，可在独立窗口打开现有 Blackbox 界面。它是供本机试用的实验构建，不是面向公开分发的 Developer ID 签名、公证版。需要 macOS 14 或更新版本、Swift 工具链、Node.js 与 npm；在仓库根目录运行：

~~~bash
./script/build_and_run.sh --build-only
~~~

`--build-only` 构建并校验仓库内的 `.app`，不会启动应用、关闭现有预览或替换 `/Applications` 中的副本。`--verify` 会启动构建结果并检查本机服务；`--install` 会把它复制到 `/Applications/Agent Blackbox.app` 后启动。`--verify` 和 `--install` 都会先关闭由本脚本管理的现有本机应用实例；`--install` 还会替换 `/Applications/Agent Blackbox.app`。应用内服务只监听 `127.0.0.1`。

要在不打开第二个应用窗口、不停止现有预览的情况下验证 sidecar 启停和端口回收，先运行 `--build-only`，再运行：

~~~bash
bash script/accept-macos-lifecycle.sh
~~~

该检查用临时会话目录和缓存目录启动实际打包的 Node sidecar，验证 READY、健康响应、应用终止回调、优雅停止与端口释放；它不会读取真实会话，也不模拟真实 GUI 窗口事件。

要安装到“应用程序”目录，运行：

~~~bash
./script/build_and_run.sh --install
~~~

会话目录按以下顺序解析：应用内显式选择、继承的 `DSH_SESSIONS_DIR`、继承的 `DSH_HOME/sessions/`、DSH NEXT 保存的 home 下的 `sessions/`、继承的 `DSH_DESKTOP_NEXT_HOME/sessions/`，最后是 `~/.dsh/sessions/`。应用只读解析 `~/Library/Application Support/DSH NEXT/home/desktop-next-location.json` 中的绝对路径 `home` 字段；文件缺失或无效时才使用 `DSH_DESKTOP_NEXT_HOME`。DSH NEXT 的 `desktop-next-last-home.json` 只记录上次启动目录，不是当前目录设置，应用不会读取它。应用在窗口顶部“更改目录…”中可改选一个 `sessions/` 目录或 DSH home 目录；应用自己的选择保存在 `~/Library/Application Support/AgentBlackbox/settings.json`，与 DSH 数据分开。Finder 启动不会读取 shell 配置来补上环境变量。应用缓存写在 `~/Library/Caches/AgentBlackbox/`，不会写入 DSH 目录。

应用只读取所选 DSH 会话目录中的会话记录，以及上述单个 DSH NEXT home 路径指针；指针必须是当前用户拥有的私有普通文件，且路径必须是绝对路径并指向现存的真实目录。应用不读取 DSH provider 凭据、模型设置、插件设置、定价文件或其他 profile 文件，也不修改 DSH NEXT 设置、DSH profile、会话或其他文件。目录不可读时，窗口会显示恢复提示，可重新选择目录。自动更新目前未启用；Developer ID 签名、公证流程和更新源尚未就绪，本机脚本使用的 ad-hoc 签名只供本地实验。

因此它可以独立查看和分析已有会话，但不负责启动 agent、登录账号或管理 DSH runtime/profile；这部分仍由 DSH 提供。

## 你可以用它做什么

### 1. 回放一次会话，找到具体事件

回放区保留会话时长、工具调用耗时和可缩放时间轴；工具瀑布按时间展示每次调用，事件检查器可以搜索并查看结构化 payload。拖动可见把手可调整左右面板和底部时间线，中间主区自动填满剩余空间；窄屏右栏展开为抽屉后，可拖左边缘调宽，手机宽度下顶部指标栏可拖底边调高。键盘方向键可微调，Home 恢复默认；布局偏好保存在本机。窄屏下会话对比入口仍可见，Token 曲线、阻塞归因与会话构成可从“展开分析”访问。

成功、失败、已有返回但没有成败标记、仍在等待返回会分开统计。Codex 的部分工具记录只保存返回内容，不保存退出码；这类调用会显示“已返回（成败未记录）”，不会被算作成功或失败。失败导航按事件序号逐条定位，即使多个事件拥有相同时间戳也不会跳错。

DSH 会话的“重试”页签按调度、启动和后续活动展示重试证据，可查看 provider、等待时间、失败状态与 session/turn/step 上下文。列表跟随回放位置隐藏尚未发生的后续证据，也支持搜索定位。

<p align="center"><a href="docs/retry-evidence-dark.png"><img width="900" src="docs/retry-evidence-dark.png" alt="合成 DSH 重试记录的调度、启动和后续活动证据"></a></p>
<p align="center"><sub>合成 DSH 重试记录；后续活动只表示观察到证据，不代表任务成功。</sub></p>

### 2. 看清重复问题与证据边界

可靠性页面会在本机会话中汇总重复工具失败、未知结果和 DSH 重试记录问题，并显示扫描覆盖。每条模式都能回到原会话证据。

<p align="center"><a href="docs/reliability-patterns-dark.png"><img width="900" src="docs/reliability-patterns-dark.png" alt="可靠性模式扫描页面及本机覆盖状态"></a></p>
<p align="center"><sub>合成单会话示例 · 页面同时显示扫描覆盖与回归比较入口。</sub></p>

“没读到”不会被当成“没有发生”。大型会话的尾部读取、截断内容、解码问题和未能从字节 0 读到稳定 EOF 的 DSH 源文件都会影响 coverage；界面会显示这些限制，不把不完整扫描说成零问题。重试后只有 agent 的 assistant attempt/message 事件算作活动；DSH 明确标记的内部遥测（包括隐藏的 LLM request）不算 agent activity。通过官方 schema 校验的 `model/selection` 只表示下一步路由选择，不代表请求已发生，也不算活动；provider/model 值不会复制到投影中。审批和 image offload 只有在稳定完整源上通过关联校验才会投影。通过闭合 schema 校验的 DSH catalog marker（包括 compaction 生命周期与 prune、goal change、subagent descriptor、team task、session end-seed 和 delivery acknowledgement，以及历史 team roster/mailbox）也只保留事件类型和原生 seq。嵌套对象按字段白名单完整校验，同一事件 type 任一记录错形状就整类不投影；`compaction/prune` 还要求 shadowed span 与当前 surface 一致，并由紧邻的 replace 事件按 range 和 `sourceEventSeqs` 引用该 span。投影不会带出目标、描述、身份、消息、错误等敏感 payload，也不推断压缩、goal、task 或消息送达结果。未知或关系不完整的 raw 继续计入 opaque coverage。真实生产日志目前仍没有符合正例标准的 retry-positive 会话；受控 DSH 样本不能替代这项真实覆盖。DSH 后续出现模型活动也不代表整个任务成功。

截至 2027-01-01 的候选验收，DSH 专项可靠性扫描在 worker 中完整读取了 101 个本地会话：101 个完整、raw 9,170、opaque/truncated/decoder/source-integrity 均为 0；本机用时约 81 秒。这个专项扫描不改变普通会话浏览的大文件尾读策略，也不代表“所有 runtime”扫描中未扫描的会话已覆盖。

真实会话没有出现某个模式时，不会被当作该模式已验证或已修复；候选版本会把真实覆盖与固定回归用例分开记录在本地验收报告中。

### 3. 把发现变成可复验的本地回归

可以从一条已发现的会话事件保存脱敏分类用例，再离线验证 Blackbox 对这段结构证据的分类：

~~~bash
blackbox case capture --file <会话文件> --seq <Blackbox序号> --out <用例.json>
blackbox case verify <用例.json>
~~~

也可以导出匿名快照，比较两个版本或两次实现的观察计数：

~~~bash
blackbox reliability snapshot --out <之前.json>
blackbox reliability snapshot --out <当前.json>
blackbox reliability compare --before <之前.json> --after <当前.json> --same-session-set --fail-on-increase
~~~

比较只说明记录数量的变化，不推断根因或自动宣称修复。快照只保留匿名聚合计数，无法证明两份快照来自同一批会话；比较前必须确认并传入 `--same-session-set`（网页中勾选同一批会话确认项）。`--fail-on-increase` 在覆盖完整、相同且已确认会话集合后，发现增长时返回 1；coverage 不可比或未确认会话集合时返回 2，避免把缺失数据或不同数据集当作改善。

快照 schema 版本也必须兼容。当前比较器使用 schema v3，拒绝旧 schema v1/v2；升级后请重新导出同一 schema 下的 baseline 和 candidate。会话集合确认不能绕过格式或 coverage 门禁。

## 支持的数据源

| 来源 | 本地记录 | 支持情况 |
| --- | --- | --- |
| DeepSeek Harness (DSH) | `~/.dsh/sessions/`，Zstandard 会话文件 | 支持，另有独立插件；可用 `DSH_SESSIONS_DIR` 覆盖，或将 `DSH_HOME` 指向含 `sessions/` 的目录 |
| Claude Code | `~/.claude/projects/`，JSONL | 支持 |
| Codex | `~/.codex/sessions/`，JSONL | 支持 |
| ACP | Agent Client Protocol 日志 | 实验性 |
| Blackbox NDJSON | `record` / `ingest` 生成的事件流 | 支持 |

Blackbox 读取 runtime 已经写下的本地记录，不要求为受支持的原生会话接入额外 SDK。兼容性说明的是适配器支持范围；单次扫描实际读到多少仍以报告中的 coverage 为准。

## DSH 插件

如果你主要在 DSH 里工作，可以把 Blackbox 作为侧栏与主面板插件安装：

[![npm](https://img.shields.io/npm/v/dsh-agent-blackbox?label=npm&color=4f7cff)](https://www.npmjs.com/package/dsh-agent-blackbox)

~~~bash
dsh plugin --profile desktop add dsh-agent-blackbox
~~~

重启 DSH 后即可从侧栏打开。插件独立发布，npm 包名为 **dsh-agent-blackbox**；核心 CLI 的 npm 包名仍为 **agent-blackbox-core**。DSH runtime 支持范围与逐版本验收状态见[插件 README](integrations/dsh-plugin/README.md)，也可查看[插件仓库](https://github.com/JasperPengC/dsh-agent-blackbox)或[插件市场](https://dsh-plugin.org/zh/plugins/jasperpengc/dsh-agent-blackbox)。

## 隐私与限制

- 本地读取会话文件，不修改源日志；不发送网络请求、不做遥测，也不需要账号。
- 脱敏 case 不包含会话路径、session ID、正文或工具参数；离线 verify 不会运行 agent 或模型。
- 匿名 snapshot 仅保存稳定模式指纹、允许字段、计数和 coverage；网页导入的 snapshot 在浏览器本地读取。
- 缓存和本地价格数据位于 `~/.dsh/blackbox/`；可以运行 `blackbox cache --clear` 清理缓存。
- 超过 24 MB 的原生会话默认读取尾部 8 MB；在界面可请求完整读取。未读取范围不会被当成零问题。
- 暂不支持 OpenCode / Pi 会话格式；Claude Code sidechain 不会聚合为独立 agent lane。

## 开发与项目资料

从源码体验：

~~~bash
git clone https://github.com/JasperPengC/agent-blackbox.git
cd agent-blackbox
npm install
npm run demo:ui
~~~

更多资料：

- [v0.2.1 核心发布说明](docs/releases/v0.2.1.md)
- [本地证据到回归验收记录](docs/acceptance/evidence-regression/acceptance.md)
- [变更日志](CHANGELOG.md)
- [贡献指南](CONTRIBUTING.md) · [安全政策](SECURITY.md)
- [独立 DSH 插件](https://github.com/JasperPengC/dsh-agent-blackbox)

**[MIT License](LICENSE)** · 欢迎提交 issue 和 pull request。
