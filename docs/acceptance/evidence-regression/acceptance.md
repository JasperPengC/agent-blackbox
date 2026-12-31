# 本地证据到回归闭环验收

验收日期：2026-12-31（Asia/Shanghai）
分支：`feat/evidence-regression-loop`
候选范围：`agent-blackbox-core@0.3.0-rc.1` 与独立插件 `dsh-agent-blackbox@0.3.0`；`npm view` 显示 registry latest 仍分别为 core `0.2.1`、plugin `0.2.0`。本轮仅本地验收，不创建 tag、不推送、不发布；独立客户端应用不在范围内。
产品扫描支持本机 DSH / Claude Code / Codex；本轮独立真实日志 oracle 仅覆盖 DSH，三种 runtime 的合成适配器/API 测试通过。真实日志只读；记录不含会话路径、会话 ID、正文、secret marker 或可还原 transcript 的样本。

## 验收门槛与结果

| 门槛 | 结果 | 证据 |
|---|---|---|
| Spec / plan | 部分 | spec 已纳入隔离 DSH-runtime 受控 provider 与 DSH 版本分层验收边界；隔离 RC2 桌面受控 retry 卡片、主题跟随和非空窄窗均已验收。Task 11 的窄窗样本是动态本机会话，不是受控 fixture；生产日志目标 retry 正例仍为 0。 |
| 重复问题发现 | 部分（独立 live oracle 限定 DSH；完整 coverage 仍阻断） | 2026-12-31 默认 tail policy 扫描 101 个会话（100 full、1 tail）；raw 6,898、opaque 703、truncated 0。全量读取同一批 101 个稳定文件后为 raw 9,170、opaque 944、truncated 0。审批、图片 offload、已废弃 team roster/mailbox 与已知 schema metadata 只在上下文完整、严格形状匹配时投影；剩余 opaque 仍包含生命周期、goal、delivery、subagent 和 task 状态，因此 comparator 继续返回 `coverage_incomplete`。字段形状见 `node scripts/audit-dsh-opaque-coverage.ts` 与 `--full` 输出。 |
| DSH 工具失败分类 oracle | 通过 | 最后复验的 100 个完整会话中，独立读源 `tool/result` 得到 359 条明确失败，Blackbox 分类同为 359 条；总数、原生 source seq、session owner 三种差异均为 0。 |
| DSH retry 状态 oracle | 通过（仅说明现有样本） | 独立从原始 retry/activity 行检查 319 个可比候选；oracle 预期 `retry_started_no_activity` 命中 0，产品命中 0，差异 0。incomplete evidence 的 source seq/owner 差异也为 0。319 是检查数，不是命中数；真实日志没有目标正例。此项不作为父子合并后的完整 record key/status 结论。 |
| DSH 父子合并 oracle | 通过 | 9 个含重试的父会话共 1,573 条合并记录、4,717 个 phase/activity evidence；parent 和 catalog 指向且实际被合并的 child raw rows 均纳入。完整 `(run, session, retryId, turn, step, retry)` key、status、各阶段 evidence multiset 差异均为 0，缺失/重复/错误 owner/runtime/type/source seq 均为 0。合成测试覆盖 key/status/phase/seq/runtime/owner/run 变异。 |
| 脱敏 case | 通过 | 真实 DSH 结构事件中选取 1 条工具失败与 1 条 retry evidence；两份导出均不含来源路径/session ID，固定字节重复导出一致，权限 0600，并通过真实 CLI 在新位置离线 verify。 |
| retry 目标边界修复前后对照 | 通过（合成正例；真实正例未观察） | 固定事件序列为 scheduled → started → allowlisted `dsh-internal` raw → EOF。独立 fixture oracle 预期 1 次：修复前 `e001da8` 为 0，修复后 `986bf39` 为 1。真实 DSH 日志没有正例；该跨版本结果证明规则差异，不证明真实会话中已观察到修复收益。 |
| 隔离 DSH-runtime retry 样本 | 通过（修复前/候选/独立 oracle） | 使用本机安装的 DSH runtime、临时 profile/session 与 loopback-only provider；stub 首次返回可重试 503，第二次请求保持 pending。DSH 自己写出的同一份 JSONL 快照包含 1 次 schedule、1 次 started、started 后 0 次 assistant activity；`e001da8` 修复前命中 0，候选命中 1，独立 oracle 预期 1。共 2 次 loopback 请求，被拦截的非 loopback 网络操作为 0。未读取 provider 凭据、未改用户配置、未发外网请求；原始临时日志不纳入仓库。该受控样本不冒充真实 provider 或既有用户会话。 |
| snapshot 跨版本回归比较 | 通过（15 会话 cohort 可比；101 会话完整 coverage 仍阻断） | baseline `e001da8` schema v1、candidate `d450461`。15 个 full 会话文件集合一致且 size/mtime/ctime/device/inode 在扫描期间未变化；baseline opaque=27、candidate opaque=0，comparator comparable=true、warnings=[]，5 个 tool-failure fingerprint 的 18 次观察 unchanged，目标 pattern 两版都为 0。默认 tail policy 下 101 会话仍以 `coverage_incomplete` + `coverage_mismatch` 阻断：baseline 6,934 raw / 1,270 opaque / 40 truncated / 1 tail，candidate 6,898 / 703 / 0 / 1；9 个 fingerprint 的 361 次观察 unchanged，仅作诊断。acceptance-only full read 按每个会话一一匹配的 57 个 compaction、24 个 developer、184 个 model-selection、122 个 approval、259 个 image-offload、32 个 team marker 归一化 baseline；两侧均为 raw 9,170 / opaque 944 / truncated 0 / sourceIntegrityIssues 0，warnings 仅 `opaque_raw_events_present`，comparison 仍因 `coverage_incomplete` 阻断。full-read 的 9 个 fingerprint、430 次观察 unchanged。 |
| 本地 API 与插件挂载路径 | 通过 | API 参数、worker refresh、缓存清理、source allowlist、`/blackbox/api/case` 下载及固定错误响应自动测试通过。 |
| DSH 前缀可靠性路由 | 通过（当前源码自动测试） | `test/plugin.test.ts` 覆盖 `/blackbox/reliability`、宿主剥前缀后的 `/reliability`、可靠性页面脚本依赖与 `/blackbox/api/reliability` fixture 扫描。 |
| 主回放区实时布局 | 通过（Chromium 四种 viewport；RC2 桌面宽/窄窗） | `refreshStatic()` 现会触发布局、执行流、最近事件和瀑布 renderer 重绘；窄屏保留会话对比，并通过“展开分析”访问 Token、阻塞归因和会话构成。Chromium 1280×720、390×844、390×600 与 390×480 均无横向溢出，390×480 分析覆盖层不压缩回放区。RC2 桌面约 526 CSS px 窄窗显示动态本机会话的非空工具瀑布和时间线；DOM root/body 的 scrollWidth 与 clientWidth 均为 526，无页面级横向溢出。样本不是受控 fixture。 |
| 官方最新 DSH runtime 与桌面宿主 | 通过（RC2 latest/next 验收范围） | 2026-12-31 复查官方 npm registry，`@deepseek-ai/dsh` 的 `latest` / `next` 仍为 `0.4.0-rc.2`，`alpha` 为 `0.4.1-alpha.1`；Node engine 为 `^24.22.3 || >=26.13.1`。Node `24.22.3` 下在隔离 `HOME` / `DSH_HOME` 安装官方 CLI，通过官方插件管理器安装独立候选 tarball；未认证路由返回 401、token exchange 返回 303，认证首页和 `/blackbox/reliability` 返回 200。隔离 DSH Web profile 在 Chromium 中实际加载插件并渲染 bundled dashboard fixture；1280×720 下会话时长与指标、工具瀑布、分析区、会话对比入口、时间轴均可见。DSH `0.4.0-rc.2` 隔离桌面应用中，受控 retry-positive 会话在切换器可见并可打开，重试页签显示 1/1 条卡片；宿主明暗主题切换后插件同步变化。桌面非空动态 Codex 会话在约 526 CSS px 下显示工具瀑布和时间线；DOM root/body 的 scrollWidth 与 clientWidth 均为 526，无页面级横向溢出。该动态样本不是受控 fixture。alpha `0.4.1-alpha.1` 不在本次逐版本验收范围。 |
| DSH runtime 声明范围 | 通过（清单与文档一致） | `integrations/dsh-plugin/package.json` 与中英文 README 统一声明 `>=0.2.0-rc.2 <0.3.0-0`、`0.3.0-rc.3`、`0.4.0-rc.2`。`.3-rc.3` 有 DSH NEXT 宿主现场记录；`.4-rc.2` 有隔离官方 CLI、插件安装、认证、路由和 Web/桌面渲染 smoke；`.4-rc.1` 的窄屏与同源宿主主题结果仅作历史 UI 记录，不属于当前逐版本兼容声明。其它范围是兼容声明，不表示每个版本都分别跑过桌面 E2E。 |
| 本地包验收范围 | 通过（候选均保留本地） | 核心 `verify:pack` 安装 13 MB `agent-blackbox-core@0.3.0-rc.1` tarball，并通过 CLI、API 与静态资源 smoke；主仓 private 插件开发包 `plugin:pack` 产物 757 KB。独立 `dsh-agent-blackbox@0.3.0` 已同步本轮 build，测试 9/9、83-file tarball 安装 smoke 通过，验证 retry/reliability API 与静态资源；测试 roots 指向临时空目录。核心提交 `d450461`，独立插件提交 `ae96b28`；插件 SRI 为 `sha512-+b1Bs5vzWwIOyovlHdMQ/4o0HKpsrtBKDu+LQGaOQRgndtWYVEMZOyLxgTId36RGnXATd03cNJGw3RpVjGFBVQ==`。候选仅保留本地，不发布或推送。 |
| macOS 独立应用（不在本轮范围） | 不计入核心包 / 插件门禁 | 独立 app 的生命周期证据保留在历史 Task 14；本轮不建设客户端分发，也不要求签名、公证、自动更新或 XCTest。 |
| 当前运行中的 DSH UI | 部分通过（桌面 UI 窄窗通过；真实生产 retry 正例仍缺） | 当前桌面 DSH NEXT 为 `2.0.29-next` / runtime `0.3.0-rc.3`，已加载指向当前 worktree 的插件；AX/截图确认真实会话的指标、工具耗时瀑布、分析区和时间轴可见。隔离 DSH `0.4.0-rc.2` 桌面宿主安装独立插件 `0.3.0` 后，DSH runtime 写入的受控 retry-positive session 显示 1/1 条卡片；宿主浅深色跟随已验。动态本地 Codex 会话在约 526 CSS px 下仍显示非空瀑布与时间线，root/body 横向尺寸均为 526px。此前的合成四工具演示与 Web 空会话检查各自保留为独立证据。生产 DSH 日志没有目标 retry-positive 样本。 |
| 浏览器界面 | 通过（本机 Chrome 自动化验收） | 有头/无头浏览器均不改扩展设置；本轮用本机 Chrome 自动化实例分别检查 1280×900 与 390×844。可靠性页实际扫描本机 DSH/Claude Code/Codex 记录并显示 coverage；另用受控完整 coverage report 与 schema v2 快照，通过 Playwright `setInputFiles` 验证未确认时提示先确认、确认后可比较、替换快照会重置确认；选择快照后没有新增网络请求，390px 下 document/body 宽均为 390px、无横向溢出，页面未捕获到未处理异常。该交互测试使用网页 file input 自动注入文件，没有打开操作系统原生文件选择器；本机 Chrome 扩展的文件访问设置未修改。 |

## 自动验证

本轮已完成的门禁：

- `npm test` — 304/304 通过（包含 DSH compaction / developer-message / model-selection、approval/image-offload/team marker schema 正反例、zstd 完整性、replace/source refs 保守拒绝、retry step 隔离、主题同步与 live projection 回归；team-marker 端到端定向复跑 20/20）。
- `npm run typecheck` — 通过。
- `npm run build` — 通过。
- `./script/build_and_run.sh --build-only` — 通过：构建并校验 x86_64 `.app`，没有关闭或替换 `/Applications` 中的运行实例。
- `bash script/accept-macos-lifecycle.sh` — 通过：临时 sessions/cache 下实际启动打包 sidecar，READY 与 health=200，调用 app termination delegate 后端口不可达；现有安装 app 与 sidecar 仍运行。
- `bash script/accept-macos-last-window-close.sh` — 通过：隔离 harness 的真实可见 `NSWindow` 关闭后，AppKit 返回 terminate=true 并调用 `applicationWillTerminate`；只用临时 sessions/cache 的 sidecar PID 与 health endpoint 都退出。窗口用 `orderBack` 排后且未激活 app；8 秒 watchdog 未触发。
- `npm run verify:pack` — 通过：`agent-blackbox-core@0.3.0-rc.1` 的 13 MB tarball 从空项目安装并完成 CLI、API 与静态资源冒烟。
- `npm run plugin:pack` — 通过：生成并验收当前仓库 `private` 本地插件开发包；它不是独立插件仓库的发布包。
- `node scripts/accept-evidence-regression-cross-version.ts` — 通过：baseline `e001da8` / candidate `d450461`。15 会话 cohort 完整且文件身份未变化，逐会话 native seq 对账后 comparable=true、warnings=[]；baseline opaque=27、candidate=0。默认 101 会话 baseline/candidate opaque=1,270/703、truncated=40/0、tail=1，仍以 coverage 不完整阻断。full-read 101 会话按六类已知 marker 逐 seq 归一化后，两侧 raw=9,170、opaque=944、truncated=0、sourceIntegrityIssues=0；只剩 `opaque_raw_events_present`，comparability 仍为 false。
- `node scripts/accept-evidence-regression.ts` — 通过：本机 DSH retry oracle 检查 319 个可比候选，预期正例 0、产品正例 0、差异 0；工具失败独立 oracle 与产品均为 359 条、差异 0。101 个会话中 100 个默认 full、1 个 tail，raw 6,898、opaque 703、truncated 0。真实日志没有 retry-positive 正例。
- `node scripts/accept-dsh-controlled-retry.mjs` — 通过：最终门禁重跑结果为 `requests=2, scheduled=1, started=1, before=0, candidate=1, oracle=1, nonLoopbackNetworkAttempts=0`。
- `node scripts/accept-dsh-retries.ts` — 通过：101 个会话、2,858 组完整 retry 配对、1 组仅调度；独立源 oracle 验证 57 条 compaction model call（full read 57）。activity/retry 计数、父子合并与真实 HTTP 查询差异均为 0；3 次查询 p50 51.554 ms / p95 63.928 ms。
- 跨版本脚本中的固定边界对照 — 通过：独立 fixture oracle 预期 1，修复前 0、修复后 1。
- `git diff --check` — 通过。

本轮源码测试为 304/304，typecheck、build、核心 tarball smoke、主仓插件打包、独立插件 83-file tarball smoke 和跨版本逐会话 seq 对账均通过。完整扫描已将 compaction summary 57 条、developer/message 24 条、model/selection 184 条、approval 122 条、image/offload 259 条及 team roster/mailbox 32 条按严格 schema 与关系规则投影，opaque 从上一轮的 1,357 降到 944；默认窗口 opaque 为 703、tail 为 1。剩余 8 类 opaque 仍带生命周期、goal、delivery、subagent 或 task 语义，full snapshot 因 coverage 不完整继续阻断。15 会话真实 cohort comparable=true；101 会话的完整 coverage 仍不可比。真实生产 retry-positive 样本仍缺，受控 DSH runtime 正例不能替代。客户端分发不属于本轮目标。

独立 oracle 与脱敏导出入口：`scripts/accept-evidence-regression.ts`。脚本仅输出匿名 metrics；临时 case/snapshot 文件写入用户私有临时目录并设为 `0600`。真实 case 复制到新的临时目录后再由 CLI verify。

## 已知覆盖边界

2026-12-31 的默认扫描发现一个大于 fast-tail 阈值的会话。严格完整源投影后，默认窗口为 raw 6,898、opaque 703、truncated 0、tail 1；全量扫描同一 101 个稳定文件为 raw 9,170、opaque 944、truncated 0、tail 0，`sourceIntegrityIssues=0`。全量已投影 57 条 `compaction/summary`、24 条 `developer/message`、184 条 `model/selection`、122 条审批记录、259 条 `image/offload` 和 32 条历史 team roster/mailbox marker；每种 marker 均按原生 seq 核对并清除敏感 payload。snapshot comparator 仍因 944 条有语义的 opaque raw 以 `coverage_incomplete` 阻断；不把 pattern delta 当成修复结论。

full-read 剩余 opaque 结构只输出事件类型、字段名、字段类型和结构数量，不包含字段值、路径、会话 ID 或正文。聚合结果如下：

| 事件族 | 记录数 | 观察到的结构 | 保留 opaque 的原因 |
| --- | ---: | --- | --- |
| `compaction/start`、`compaction/end`、`compaction/prune` | 416 | `compactionId/turn`；结束记录可带 `error`；prune 带 range、seq 列表和 token 数 | prune 会改变有序 surface；仅按事件类型剥离会丢失重建上下文 |
| `goal/change` | 200 | set / clear 两种结构；set 带嵌套 goal 对象 | goal 可包含用户文字，且状态语义尚未投影 |
| `session-log-deepseek/delivery-accepted` | 141 | 格式版本、session 标识与 `throughSeq` | 包含会话关联字段，保留原始 coverage blocker |
| `session/end-seed` | 123 | 空 data 或 `inherited` 布尔值 | 终止/继承语义还没有 adapter 解释 |
| `subagent/descriptor` | 44 | 4 种 key 组合，含可选 agent/model/provider/toolFilter | 影响子 agent 的归属与配置解释 |
| `team/task` | 20 | version、team ID 与 task 对象 | 任务状态尚未映射到有证据的产品语义 |

以上 944 条 opaque 记录都未带 `ignorable: true`。`team/member`、`team/message/queued`、`team/message/delivered` 共 32 条通过严格 version 2 schema 子集后只保留 type 与 seq；未知字段或错形状会让同 type 的整组记录继续 opaque，queued/delivered 不推断配对。审批与 image offload 也经过完整有序上下文校验；失败时整组保留 opaque。model selection 只留下脱敏类型与原生 seq，不生成模型 activity。余下 8 类含生命周期、goal、delivery、归属或任务状态，当前 adapter 不具备足够上下文，继续阻止全量结论。

生产 DSH 会话只读扫描仍无目标 retry-positive；这与隔离 runtime 样本分开报告。受控路径使用本机 DSH runtime 和 loopback-only provider，由 DSH 自己持久化 retry 事件；修复前命中 0，candidate 与独立 oracle 命中 1。这只证明受控持久化路径上的规则差异，不代表生产 provider 或历史用户会话已出现该模式。当前 DSH NEXT `2.0.29-next` / runtime `0.3.0-rc.3` 与官方 npm `latest` / `next` `0.4.0-rc.2` 的 UI 证据分别保留；后者隔离桌面已显示 DSH runtime 写入的 1/1 retry 卡片并跟随主题，约 526 CSS px 下非空瀑布和时间线也已现场确认。该窄窗样本是动态本机会话，不是受控 fixture。独立插件 `0.3.0` 候选已本地同步、提交和通过 tarball smoke。客户端分发、签名、公证与自动更新不属于本轮门槛。

浏览器调试面板未列入无错误结论。窄屏布局已在本机 Chrome 自动化实例按 390×844 viewport 实测，并由资源测试锁定关键断点；验收结论不包含 DevTools console-clean。
