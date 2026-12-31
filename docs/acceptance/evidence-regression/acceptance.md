# 本地证据到回归闭环验收

验收日期：2026-12-31（Asia/Shanghai）
分支：`feat/evidence-regression-loop`
候选范围：核心包本地版本为 `0.3.0-rc.1`，独立插件候选为 `0.3.0`；仅本地验收，不创建 tag、不推送、不发布。macOS app 仍是本机实验构建，不列入已签名公开分发产物。
产品扫描支持本机 DSH / Claude Code / Codex；本轮独立真实日志 oracle 仅覆盖 DSH，三种 runtime 的合成适配器/API 测试通过。真实日志只读；记录不含会话路径、会话 ID、正文、secret marker 或可还原 transcript 的样本。

## 验收门槛与结果

| 门槛 | 结果 | 证据 |
|---|---|---|
| Spec / plan | 部分 | spec 已纳入隔离 DSH-runtime 受控 provider 与 DSH 版本分层验收边界；隔离 RC2 桌面受控 retry 卡片、主题跟随和非空窄窗均已验收。Task 11 的窄窗样本是动态本机会话，不是受控 fixture；生产日志目标 retry 正例仍为 0。 |
| 重复问题发现 | 通过（独立 live oracle 限定 DSH） | 2026-12-31 复验发现 101 个 DSH 会话，其中 100 full、1 tail；按 DSH schema 将 36 条 compaction 模型调用投影为不带正文且不参与 step 关联的活动标记后，coverage 为 raw 6,898、opaque 1,234、truncated 4。原始 opaque 共 15 种类型，投影后剩余 14 种；4 条截断均匹配到完整源帧，且均为 `developer/message`。 |
| DSH 工具失败分类 oracle | 通过 | 最后复验的 100 个完整会话中，独立读源 `tool/result` 得到 359 条明确失败，Blackbox 分类同为 359 条；总数、原生 source seq、session owner 三种差异均为 0。 |
| DSH retry 状态 oracle | 通过（仅说明现有样本） | 独立从原始 retry/activity 行检查 266 个可比候选；oracle 预期 `retry_started_no_activity` 命中 0，产品命中 0，差异 0。incomplete evidence 的 source seq/owner 差异也为 0。266 是检查数，不是命中数；真实日志没有目标正例。此项不作为父子合并后的完整 record key/status 结论。 |
| DSH 父子合并 oracle | 通过 | 9 个含重试的父会话共 1,573 条合并记录、4,717 个 phase/activity evidence；parent 和 catalog 指向且实际被合并的 child raw rows 均纳入。完整 `(run, session, retryId, turn, step, retry)` key、status、各阶段 evidence multiset 差异均为 0，缺失/重复/错误 owner/runtime/type/source seq 均为 0。合成测试覆盖 key/status/phase/seq/runtime/owner/run 变异。 |
| 脱敏 case | 通过 | 真实 DSH 结构事件中选取 1 条工具失败与 1 条 retry evidence；两份导出均不含来源路径/session ID，固定字节重复导出一致，权限 0600，并通过真实 CLI 在新位置离线 verify。 |
| retry 目标边界修复前后对照 | 通过（合成正例；真实正例未观察） | 固定事件序列为 scheduled → started → allowlisted `dsh-internal` raw → EOF。独立 fixture oracle 预期 1 次：修复前 `e001da8` 为 0，修复后 `986bf39` 为 1。真实 DSH 日志没有正例；该跨版本结果证明规则差异，不证明真实会话中已观察到修复收益。 |
| 隔离 DSH-runtime retry 样本 | 通过（修复前/候选/独立 oracle） | 使用本机安装的 DSH runtime、临时 profile/session 与 loopback-only provider；stub 首次返回可重试 503，第二次请求保持 pending。DSH 自己写出的同一份 JSONL 快照包含 1 次 schedule、1 次 started、started 后 0 次 assistant activity；`e001da8` 修复前命中 0，候选命中 1，独立 oracle 预期 1。共 2 次 loopback 请求，被拦截的非 loopback 网络操作为 0。未读取 provider 凭据、未改用户配置、未发外网请求；原始临时日志不纳入仓库。该受控样本不冒充真实 provider 或既有用户会话。 |
| snapshot 跨版本回归比较 | 通过（完整 cohort 可比；全量严格阻断） | 2026-12-31 以 `e001da8` schema v1 为 baseline、候选源码提交 `5e71fc918a3b03a44e195943043d201d8d2d23c3` 为 analyzer candidate。15 个 full 会话两版发现相同文件集，raw 均为 271；用 baseline 自身 decoder 重读后 opaque=0，验收专用投影后 comparator comparable=true、warnings=[]，4 个 tool-failure fingerprint 的 24 次观察均 unchanged；目标 pattern 两版都为 0。原始 v1 直接输入当前 comparator 会得到 `invalid_before_snapshot`。全量 101 个会话（100 full、1 tail）的 9 个 tool-failure fingerprint、361 次观察均 unchanged；候选 raw 6,898、opaque 1,234、truncated 4、tail 1，baseline 对应为 6,934、1,270、40、1，因此 comparator 以 `coverage_incomplete` 和 `coverage_mismatch` 阻断。全量模式差异仅作诊断。 |
| 本地 API 与插件挂载路径 | 通过 | API 参数、worker refresh、缓存清理、source allowlist、`/blackbox/api/case` 下载及固定错误响应自动测试通过。 |
| DSH 前缀可靠性路由 | 通过（当前源码自动测试） | `test/plugin.test.ts` 覆盖 `/blackbox/reliability`、宿主剥前缀后的 `/reliability`、可靠性页面脚本依赖与 `/blackbox/api/reliability` fixture 扫描。 |
| 主回放区实时布局 | 通过（Chromium 四种 viewport；RC2 桌面宽/窄窗） | `refreshStatic()` 现会触发布局、执行流、最近事件和瀑布 renderer 重绘；窄屏保留会话对比，并通过“展开分析”访问 Token、阻塞归因和会话构成。Chromium 1280×720、390×844、390×600 与 390×480 均无横向溢出，390×480 分析覆盖层不压缩回放区。RC2 桌面约 526 CSS px 窄窗显示动态本机会话的非空工具瀑布和时间线；DOM root/body 的 scrollWidth 与 clientWidth 均为 526，无页面级横向溢出。样本不是受控 fixture。 |
| 官方最新 DSH runtime 与桌面宿主 | 通过（RC2 latest/next 验收范围） | 2026-12-31 复查官方 npm registry，`@deepseek-ai/dsh` 的 `latest` / `next` 仍为 `0.4.0-rc.2`，`alpha` 为 `0.4.1-alpha.1`；Node engine 为 `^24.22.3 || >=26.13.1`。Node `24.22.3` 下在隔离 `HOME` / `DSH_HOME` 安装官方 CLI，通过官方插件管理器安装独立候选 tarball；未认证路由返回 401、token exchange 返回 303，认证首页和 `/blackbox/reliability` 返回 200。隔离 DSH Web profile 在 Chromium 中实际加载插件并渲染 bundled dashboard fixture；1280×720 下会话时长与指标、工具瀑布、分析区、会话对比入口、时间轴均可见。DSH `0.4.0-rc.2` 隔离桌面应用中，受控 retry-positive 会话在切换器可见并可打开，重试页签显示 1/1 条卡片；宿主明暗主题切换后插件同步变化。桌面非空动态 Codex 会话在约 526 CSS px 下显示工具瀑布和时间线；DOM root/body 的 scrollWidth 与 clientWidth 均为 526，无页面级横向溢出。该动态样本不是受控 fixture。alpha `0.4.1-alpha.1` 不在本次逐版本验收范围。 |
| DSH runtime 声明范围 | 通过（清单与文档一致） | `integrations/dsh-plugin/package.json` 与中英文 README 统一声明 `>=0.2.0-rc.2 <0.3.0-0`、`0.3.0-rc.3`、`0.4.0-rc.2`。`.3-rc.3` 有 DSH NEXT 宿主现场记录；`.4-rc.2` 有隔离官方 CLI、插件安装、认证、路由和 Web/桌面渲染 smoke；`.4-rc.1` 的窄屏与同源宿主主题结果仅作历史 UI 记录，不属于当前逐版本兼容声明。其它范围是兼容声明，不表示每个版本都分别跑过桌面 E2E。 |
| 本地包验收范围 | 通过（独立插件候选已本地提交） | 核心 `verify:pack` 从 tarball 安装并通过 CLI/API/静态资源冒烟；当前本地核心 candidate version 为 `0.3.0-rc.1`。主仓 `plugin:pack` 构建 `private: true` 的 `dsh-agent-blackbox@0.1.1` 开发副本，且该 tarball 已由 DSH `0.4.0-rc.2` 插件管理器安装并运行。独立插件仓库候选 `dsh-agent-blackbox@0.3.0` 已同步主仓核心/页面、双语 README 与 runtime 范围；插件将核心构建产物内置，不依赖 `agent-blackbox-core` npm 包，manifest 声明的 peer dependency 是 `@deepseek-ai/dsh`。独立包测试 9/9、tarball 临时安装 smoke 通过，验证有效 `/api/retries` 和 `/api/reliability` 终态响应 shape。烟测在请求前将 DSH/Claude/Codex roots 指向临时空目录，不扫描真实会话。独立插件功能同步提交 `4ef9a5a`，桌面 RC2 验收文档补充提交 `98e18b4`；本轮复验 tarball SRI 为 `sha512-xJo8KN/IAZI0IZ2imvEHvaLViwhsrHAPka40E3BpYPNtqZCXYxFjIeg1gpTD9PCuxmLjQVIoyUDLnXaogku9tQ==`。 |
| macOS 独立应用 | 部分通过（隔离生命周期通过；公开分发条件未满足） | `/Applications/Agent Blackbox.app` 已安装并正在运行；native window 内 overview 和 loopback UI 已实际显示。当前机器没有 DSH NEXT `desktop-next-location.json`；本机 DSH NEXT `app.asar` 源码确认该文件才决定选择目录，缺失时用 `DSH_DESKTOP_NEXT_HOME` 或 `~/.dsh`，`desktop-next-last-home.json` 仅是上次启动记录，因此独立 app 的 `~/.dsh/sessions` 回退与宿主默认一致。自定义 home 的真实 pointer 仍未出现；path precedence、pointer 安全校验和 app settings 由合成 Swift harness 检查。应用只读会话目录，不启动 DSH runtime，也不读模型/插件/凭据设置。Swift Release 构建和 bundle 校验通过；复跑 `swift test --package-path macos` 报 `no such module 'XCTest'`，`xcode-select -p` 指向 `/Library/Developer/CommandLineTools`、`xcrun --find xctest` 不可用且 `/Applications` 下无 Xcode app。`bash script/accept-macos-lifecycle.sh` 不依赖 XCTest，使用临时 sessions/cache 启动实际打包 sidecar，验证 READY、HTTP 200，并确认优雅停止和端口释放。`bash script/accept-macos-last-window-close.sh` 通过：隔离 harness 使用 regular NSApplication 和真实可见 `NSWindow`，窗口排在后方且不激活应用；关闭后 AppKit 请求终止并调用 `applicationWillTerminate`，sidecar PID 与 health 端点均退出，8 秒 watchdog 未触发。`./script/build_and_run.sh --build-only` 通过且没有启动/替换预览；复查时 `/Applications` 原 app PID 79661 与 sidecar PID 79670 仍存活，health 返回 200。自动更新未实现；Developer ID 签名、公证与签名 appcast 属公开发行阶段。 |
| 当前运行中的 DSH UI | 部分通过（桌面 UI 窄窗通过；真实生产 retry 正例仍缺） | 当前桌面 DSH NEXT 为 `2.0.29-next` / runtime `0.3.0-rc.3`，已加载指向当前 worktree 的插件；AX/截图确认真实会话的指标、工具耗时瀑布、分析区和时间轴可见。隔离 DSH `0.4.0-rc.2` 桌面宿主安装独立插件 `0.3.0` 后，DSH runtime 写入的受控 retry-positive session 显示 1/1 条卡片；宿主浅深色跟随已验。动态本地 Codex 会话在约 526 CSS px 下仍显示非空瀑布与时间线，root/body 横向尺寸均为 526px。此前的合成四工具演示与 Web 空会话检查各自保留为独立证据。生产 DSH 日志没有目标 retry-positive 样本。 |
| 浏览器界面 | 通过（本机 Chrome 自动化验收） | 有头/无头浏览器均不改扩展设置；本轮用本机 Chrome 自动化实例分别检查 1280×900 与 390×844。可靠性页实际扫描本机 DSH/Claude Code/Codex 记录并显示 coverage；另用受控完整 coverage report 与 schema v2 快照，通过 Playwright `setInputFiles` 验证未确认时提示先确认、确认后可比较、替换快照会重置确认；选择快照后没有新增网络请求，390px 下 document/body 宽均为 390px、无横向溢出，页面未捕获到未处理异常。该交互测试使用网页 file input 自动注入文件，没有打开操作系统原生文件选择器；本机 Chrome 扩展的文件访问设置未修改。 |

## 自动验证

本轮已完成的门禁：

- `npm test` — 278/278 通过（包含 DSH compaction schema 投影边界、retry step 隔离、主题同步、dashboard density 与 live projection 回归）。
- `npm run typecheck` — 通过。
- `npm run build` — 通过。
- `./script/build_and_run.sh --build-only` — 通过：构建并校验 x86_64 `.app`，没有关闭或替换 `/Applications` 中的运行实例。
- `bash script/accept-macos-lifecycle.sh` — 通过：临时 sessions/cache 下实际启动打包 sidecar，READY 与 health=200，调用 app termination delegate 后端口不可达；现有安装 app 与 sidecar 仍运行。
- `bash script/accept-macos-last-window-close.sh` — 通过：隔离 harness 的真实可见 `NSWindow` 关闭后，AppKit 返回 terminate=true 并调用 `applicationWillTerminate`；只用临时 sessions/cache 的 sidecar PID 与 health endpoint 都退出。窗口用 `orderBack` 排后且未激活 app；8 秒 watchdog 未触发。
- `npm run verify:pack` — 通过：`agent-blackbox-core@0.3.0-rc.1` 的 13 MB tarball 从空项目安装并完成 CLI、API 与静态资源冒烟。
- `npm run plugin:pack` — 通过：生成并验收当前仓库 `private` 本地插件开发包；它不是独立插件仓库的发布包。
- `node scripts/accept-evidence-regression-cross-version.ts` — 通过：baseline `e001da8` / analyzer candidate `5e71fc918a3b03a44e195943043d201d8d2d23c3`，15 个完整会话 comparable=true、warnings=[]；101 个会话全量结果保持 `coverage_incomplete` + `coverage_mismatch`，opaque raw 1,234、truncated 4、tail 1，pattern 差异只作诊断。
- `node scripts/accept-evidence-regression.ts` — 通过：本机 DSH retry oracle 检查 266 个可比候选，预期正例 0、产品正例 0、差异 0；101 个会话中 100 个完整、1 个 tail，raw 6,898、opaque 1,234、truncated 4。
- `node scripts/accept-dsh-controlled-retry.mjs` — 通过：最终门禁重跑结果为 `requests=2, scheduled=1, started=1, before=0, candidate=1, oracle=1, nonLoopbackNetworkAttempts=0`。
- `node scripts/accept-dsh-retries.ts` — 通过：101 个会话、2,858 组完整重试配对、1 组仅调度；独立源 oracle 验证文件级 57 条 compaction model call（33 full + 24 tail），adapter 活动计数一致。coverage 窗口只包含 33 full + 3 tail，另外 21 条 tail head 仍由 partial coverage 阻断；全部 activity / retry 计数、父子合并与真实 HTTP 查询差异均为 0。3 次查询 p50 65.842 ms / p95 67.972 ms。
- 跨版本脚本中的固定边界对照 — 通过：独立 fixture oracle 预期 1，修复前 0、修复后 1。
- `git diff --check` — 通过。

主仓 278 项测试、typecheck、build、核心 tarball 与主仓插件打包均通过。针对真实 DSH raw 的 schema 投影仅移除 36 条已确认的 compaction 模型调用正文/opaque 标记；未知字段保留 raw。跨版本完整 cohort 15/15 可比且 4 个 tool-failure fingerprints 的 24 次观察 unchanged；全量 comparator 继续因 opaque raw、4 条 truncation 和 1 个 tail 阻断。隔离 GUI 最后窗口退出链本轮通过；生产真实 retry-positive 样本、DSH NEXT pointer、自带 XCTest/Xcode 环境及公开签名/公证仍是剩余门槛，因此整体候选仍不能标为完全通过。

独立 oracle 与脱敏导出入口：`scripts/accept-evidence-regression.ts`。脚本仅输出匿名 metrics；临时 case/snapshot 文件写入用户私有临时目录并设为 `0600`。真实 case 复制到新的临时目录后再由 CLI verify。

## 已知覆盖边界

2026-12-31 复验的 101 个 DSH 会话中，一个会话超过完整读取阈值；在严格投影 36 条 schema-valid `compaction/summary` 模型调用后，候选记录 raw 6,898 条，其中 1,234 条 opaque、4 条 truncated；4 条截断均匹配完整源帧并属于 `developer/message`。全量 snapshot 比较仍因 opaque raw、truncation 和 tail 保守阻断。15 个完整会话子集已做真实跨版本比较且未见工具失败回归，但生产日志仍没有 retry-started-without-activity 正例；“没有被记录到”不能被当成“没有问题”。

生产 DSH 会话只读扫描仍无目标正例；这与隔离 runtime 样本分开报告。安全复现路径使用本机 DSH runtime 和只监听 loopback 的受控 provider，由 DSH 自己持久化 retry 事件，因此没有真实 provider 账单或用户会话中断。同一原生日志在修复前命中 0、candidate 与独立 oracle 命中 1，证明这条受控 DSH 持久化路径上的版本差异；不代表生产 provider 或历史用户会话已出现该模式。固定 fixture 对照、生产真实日志 oracle 与 coverage 阻断仍分别保留。当前 worktree 插件已加载到 DSH NEXT，主要回放区的会话时长、工具瀑布、分析区和时间轴已现场确认可见。最新 DSH `0.4.0-rc.2` 隔离桌面已实际显示 DSH runtime 写入的受控 retry 卡片，明暗主题变化后插件同步；另外，约 526 CSS px 窄窗中的动态本机会话仍显示非空工具瀑布和时间线，root/body scrollWidth 与 clientWidth 均为 526。动态会话不是受控 fixture。独立插件仓库候选 `dsh-agent-blackbox@0.3.0` 的本地提交、测试与 tarball 验收均完成。

浏览器调试面板未列入无错误结论。窄屏布局已在本机 Chrome 自动化实例按 390×844 viewport 实测，并由资源测试锁定关键断点；验收结论不包含 DevTools console-clean。
