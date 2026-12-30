# agent-blackbox

<p align="center"><strong>AI 编程会话的本地飞行记录仪</strong></p>
<p align="center">回看 agent 做了什么，定位问题发生在哪里，把观察到的问题保存成脱敏结构用例，再比较之后的变化。</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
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
<p align="center"><sub>合成会话演示 · <a href="docs/playback-light.gif">查看亮色录屏</a> · <a href="docs/light.png">打开静态截图</a></sub></p>

## 为什么需要 Blackbox

AI 编程 agent 结束一个任务后，日志往往散落在不同 runtime 的本地目录里。要复盘一次调用、确认工具到底成功还是失败，或者判断同类问题是否反复出现，通常得在原始日志中来回翻找。

Blackbox 把这些已有会话记录整理成可回放、可检查的事件时间线。你可以从一条具体事件看完整上下文，也可以跨会话查看重复模式。它不需要接管 agent，也不替你猜测原因：结果未知时就显示未知，证据不完整时就标出覆盖边界。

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

## 你可以用它做什么

### 1. 回放一次会话，找到具体事件

回放区保留会话时长、工具调用耗时和可缩放时间轴；工具瀑布按时间展示每次调用，事件检查器可以搜索并查看结构化 payload。窄屏下会话对比入口仍可见，Token 曲线、阻塞归因与会话构成可从“展开分析”访问。

明确成功、明确失败、结果未知和仍在等待返回会分开统计。失败导航按事件序号逐条定位，即使多个事件拥有相同时间戳也不会跳错。

DSH 会话的“重试”页签按调度、启动和后续活动展示重试证据，可查看 provider、等待时间、失败状态与 session/turn/step 上下文。列表跟随回放位置隐藏尚未发生的后续证据，也支持搜索定位。

### 2. 看清重复问题与证据边界

可靠性页面会在本机会话中汇总重复工具失败、未知结果和 DSH 重试记录问题，并显示扫描覆盖。每条模式都能回到原会话证据。

“没读到”不会被当成“没有发生”。大型会话的尾部读取、截断内容和解码问题会影响 coverage；界面会显示这些限制，不把不完整扫描说成零问题。重试后只有 agent 的 assistant attempt/message 事件算作活动；DSH 明确标记的内部遥测（包括隐藏的 LLM request）不算 agent activity。DSH 后续出现模型活动也不代表整个任务成功。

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

快照 schema 版本也必须兼容。当前比较器拒绝旧 schema v1；升级后请重新导出同一 schema 下的 baseline 和 candidate。会话集合确认不能绕过格式或 coverage 门禁。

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
