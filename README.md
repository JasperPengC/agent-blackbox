# agent-blackbox

[English](README.en.md) · 中文

AI 编程 agent 的飞行记录仪：读取各 runtime 已经写在本地的会话日志，重建为可回放、
可检查、可对比的事件时间线。所有处理都在本机完成，无网络请求、无遥测。

[![CI](https://github.com/JasperPengC/agent-blackbox/actions/workflows/ci.yml/badge.svg)](https://github.com/JasperPengC/agent-blackbox/actions/workflows/ci.yml)
![license](https://img.shields.io/badge/license-MIT-green)
![node](https://img.shields.io/badge/node-%E2%89%A522.19-339933)
![runtime deps](https://img.shields.io/badge/runtime%20dependencies-0-blue)

![面板回放：时间轴、工具瀑布与事件检查器](docs/playback-dark.gif)

<sub>暗色主题 · 4× 回放 · 合成会话 · [亮色录屏](docs/playback-light.gif) · 网速慢可以看[静态截图](docs/light.png)</sub>

当前核心版本 **v0.2.1**，npm 包名为 **`agent-blackbox-core`**。功能、复现命令与验收证据见
[v0.2.0 验收记录](docs/releases/v0.2.0-acceptance.md)；DSH 插件在独立仓库发版。

## 功能

**回放**
- 时间轴缩放、框选、0.25×–8× 播放；焦点跟随自动跳过空闲并追踪当前工具 / 事件 / agent
- 工具瀑布（按耗时着色）与事件检查器（搜索、类型筛选、完整 payload）
- 回放时事件与工具随播放头逐步揭示，不会一次性铺满整窗
- 工具成功 / 失败 / 未知与等待结果分别计数；首次、上一个、下一个失败直接打开事件详情
- 解析诊断展示丢弃行、降级保留、raw 与截断事件，以及完整文件 / 尾部窗口的读取范围
- DSH 重试诊断列出模型请求的调度、启动、失败依据与随后观察到的模型活动，可定位每条源日志；后续活动不等于任务成功

**分析**
- 会话总览：事件、时长、工具成功率、token、成本排行
- 双会话对比：指标差值、工具构成、最慢调用
- 多 agent：DSH 子 agent 会话合并进父时间线，独立 lane 与 token 归因

**其他**
- 多 runtime、深色 / 浅色主题、键盘优先、WCAG 2.1 AA 对比度审计
- 零运行时依赖（只用 Node 内置模块）

![会话总览与成本排行](docs/overview.png)
![两个会话对比](docs/compare.png)

## 支持的 runtime

| Runtime | 数据来源 | 状态 |
| --- | --- | --- |
| DeepSeek Harness (DSH) | `~/.dsh/sessions/`（`.zstd`） | 稳定 |
| Claude Code | `~/.claude/projects/`（`.jsonl`） | 稳定 |
| Codex | `~/.codex/sessions/`（`.jsonl`） | 稳定 |
| ACP | agent-client-protocol 日志 | 实验性 |
| 录制 NDJSON | `blackbox record` 输出 | 稳定 |

## 快速开始

需要 Node.js ≥ 22.19。通过 npm 安装核心工具：

```bash
npm install -g agent-blackbox-core
blackbox demo --ui
```

也可运行 `npx agent-blackbox-core demo --ui`。npm 上不带 `-core` 的 `agent-blackbox`
属于另一个项目；两者均使用 `blackbox` 命令，同时使用时请通过完整 npm 包名运行。

DSH 插件内的仪表盘、总览与对比默认即时跟随宿主明暗主题，不继承独立页面保存的手动主题。

也可从源码运行；源码由 Node 类型擦除直接执行，无需手动构建：

```bash
git clone https://github.com/JasperPengC/agent-blackbox.git
cd agent-blackbox
npm install

npm run demo:ui              # 合成数据，浏览器打开
npm run demo                 # 合成数据，终端回放
node src/cli.ts sessions     # 列出本机会话
node src/cli.ts ui <文件>    # 打开指定会话
node src/cli.ts live         # 实时跟随最新会话
node src/cli.ts overview     # 终端成本排行
node src/cli.ts stats fixtures/reliability-demo.ndjson # 结果三态与解析问题样例
```

## v0.2.0：统计可信度与失败排查

- `tool.result.data.ok` 只有 `true` / `false` 才表示明确成功 / 失败；缺失或类型错误为未知。
  Codex 根据结构化错误、退出码或标准执行结果头判定，正文出现 `error` 不自动算失败。
  尚无返回的调用单列为等待结果；成功率 = 成功 /（成功 + 失败），排除未知与等待。
  调用与返回按 `session` / `call` 配对，不同会话可复用 call ID；工具跨度携带 `session`，
  CLI 与 API 的等待计数均来自投影中的开放调用。
- 成本依赖本地价格表。对比中缺价的一侧显示“未知”，任一侧缺价时成本差额与百分比
  不计算（API 的 `deltas.cost` 为 `null`）；已定价的真实零成本仍可比较。
- `/api/meta` 的 `coverage` 是 `full` / `tail`，仅说明本次文件字节读取范围；
  `diagnostics` 包含 `skippedLines`（丢弃）、`salvagedLines`（降级为 raw）、
  `rawEvents`、`truncatedEvents` 与最多 20 条带文件行号的 `issues`。
  NDJSON 实时追加累计计数，半行补全前不计坏行，重复读取不重复累计。
  原生适配器的前两项为 `null`，界面显示“行损失未计量”；完整文件不保证所有上游信息已保留。
  raw 内容截断会显示标记。警告不阻止正常事件回放，切换会话清空旧诊断。
- 底栏和详情抽屉的“首次失败 / 上一个 / 下一个”按钮按 `seq` 导航，只包含 `error`
  和明确 `ok:false` 的工具返回；未知结果不进入失败集合。同时间戳的失败逐一定位，
  点击时暂停播放并显示详情，首尾不循环；按钮支持 Tab 与 Enter，边界按钮禁用。
  暂停且不跟随后，实时追加仍更新当前时刻的统计并保留已选失败详情；原生重建清除旧游标。
- `GET /api/failures?direction=first` 返回 `{ count, index, event }`（`index` 从 0 开始）。
  `direction=next&seq=4` 与 `direction=previous&seq=5` 严格按序号前后查找；
  无目标时 `index` / `event` 为 `null`。非法方向、不符合安全非负整数要求的 `seq` 或前后导航缺少
  `seq` 返回 400。支持与 `/api/meta` 相同的 `file` / `full=1` 会话参数，无需下载全部 payload。
- 事件 envelope 仍为 schema v1，共 **19 种事件**。DSH 重试阶段保留原生序号、turn 与 step，缺失或歧义证据明确标出。NDJSON 查询的 `seq` 按文件接纳顺序
  从 0 连续分配安全整数，冷读与实时追加一致，源序号的大小或间隔不影响查询序号。
  空行、丢弃行和未完成的半行不占序号；查询 `seq` 与源值不同时，可选 `sourceSeq`
  保留源序号，降级原行没有有效源序号时为 `null`。原始文件保持只读。

![统计可信度、解析诊断与失败导航（暗色）](docs/reliability-dark.png)

[亮色](docs/reliability-light.png) · [窄屏暗色](docs/reliability-narrow.png) · [窄屏亮色](docs/reliability-narrow-light.png) ·
[失败详情](docs/reliability-failure.png) · [未知成本比较](docs/reliability-compare.png)

## 本地证据到回归

可靠性页面会跨 DSH、Claude Code 和 Codex 的本机会话归并重复工具失败、未知结果与 DSH 重试记录问题，并显示扫描覆盖。它只报告结构化记录中的观察，不推断根因或宣称修复成功。

```bash
# 从已发现的本机会话导出脱敏分类用例（显式指定 seq，不覆盖已有文件）
blackbox case capture --file <会话文件> --seq <Blackbox序号> --out <用例.json>
blackbox case verify <用例.json>

# 保存匿名可靠性快照并比较观察计数
blackbox reliability snapshot --out <之前.json>
blackbox reliability snapshot --out <当前.json>
blackbox reliability compare --before <之前.json> --after <当前.json> --fail-on-increase
```

用例只复验 Blackbox 对保存结构事件的分类；不复制原会话正文、参数或路径，也不运行模型或上游命令。匿名快照只保留模式指纹、允许字段和 coverage，比较结果只说明记录数变化。页面在浏览器本地读取两份快照，不会上传文件内容。`--fail-on-increase` 在覆盖不可比时以退出码 2 阻断。

本地实现与验收门槛见 [证据到回归验收记录](docs/acceptance/evidence-regression/acceptance.md)。

## DSH 插件

[![npm](https://img.shields.io/npm/v/dsh-agent-blackbox?label=npm&color=4f7cff)](https://www.npmjs.com/package/dsh-agent-blackbox)

```bash
dsh plugin --profile desktop add dsh-agent-blackbox
```

重启 DSH 后侧栏出现 *Blackbox*，主区可打开整屏面板；也可以在 DSH 的
「设置 → 插件市场」里搜索 `agent-blackbox` 安装（已收录：
[dsh-plugin.org](https://dsh-plugin.org/zh/plugins/jasperpengc/dsh-agent-blackbox)）。
dshmarket 目录同样有收录：
[awesome-dsh-plugin.com](https://awesome-dsh-plugin.com/p/JasperPengC/dsh-agent-blackbox/)。
插件源码与发版在 [dsh-agent-blackbox](https://github.com/JasperPengC/dsh-agent-blackbox)。

## 实现

- **事件溯源**：任意时刻状态 = 对前缀事件的 fold；检查点让 seek 与事件总数无关
- **适配器**：DSH / Claude Code / Codex / ACP / NDJSON → 统一事件模型（19 种事件）
- **索引**：按间隔建检查点、落盘缓存；NDJSON 增量追加，原生会话变化后重新解码建索引；HTTP API + 原生 JS 渲染

## 性能

以下为 v0.1.0 留存样本：Intel Mac（Core i7-10700 @ 2.90 GHz，macOS 14.8.9）、
Node 24.18、Chrome 155，合成 fixture 与 47 MB 会话实测。
v0.2.0 的同机基线与最终样本见 [验收记录](docs/releases/v0.2.0-acceptance.md)，不据单次样本推断普遍性能改善。

| 指标 | 数值 |
| --- | --- |
| 首次内容绘制 | 104–108 ms |
| 首屏数据（缓存命中） | 225–315 ms |
| 首屏数据（冷启动，47 MB 会话） | 2.0–2.4 s |
| 回放帧时间 | 中位 17 ms / p95 17 ms |
| 10 万事件建索引 | 129–132 ms |
| seek（有检查点） | 中位 80 µs / p95 145 µs / 最大 323 µs |
| 无检查点 seek | 20.6–21.8 ms |

`npm run bench` 复现索引与 seek 数字；`npm run perf` 测量首屏绘制。

## 数据与隐私

- 只读本地会话文件，不修改原文件
- 无网络请求、无遥测、无账号
- 缓存与价格表位于 `~/.dsh/blackbox/`，`blackbox cache --clear` 可清理
- 成本依赖本地 `pricing.json`；未知模型不计入成本合计，并在界面标注

## 已知限制

- 暂不支持 OpenCode / Pi 会话格式
- 原生会话超过 24 MB 默认读取尾部 8 MB；可用界面“加载全部”或 `full=1` 请求完整文件。
  尾部模式不会合并窗口外的子 agent 目录；读取范围与上游信息保留程度是不同概念
- 原生会话变化后重新解码所选文件范围并重建索引，刷新会关闭旧事件详情。
  原地重写若事件数、时长、失败数和诊断摘要均未改变，需手动刷新页面
- Claude Code 的 sidechain 事件暂未聚合为独立 lane
- 插件目前针对 DSH 验证；其他编辑器可用独立服务模式

## 相关仓库

- [dsh-agent-blackbox](https://github.com/JasperPengC/dsh-agent-blackbox) — DSH 插件（npm `dsh-agent-blackbox`）

## 参与贡献

欢迎 issue 和 PR，见 [CONTRIBUTING.md](CONTRIBUTING.md)；安全问题见 [SECURITY.md](SECURITY.md)。

## 社区

本项目在 [LINUX DO](https://linux.do) 社区推广。

## 许可证

MIT，见 [LICENSE](LICENSE)。
