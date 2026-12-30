# 本地证据到回归闭环验收

验收日期：2026-12-30（Asia/Shanghai）
分支：`feat/evidence-regression-loop`
候选范围：仅本地验收；`package.json` 仍为现有 `0.2.1`，尚未指定下一发版版本号；本轮不创建 tag、不推送、不发布。
产品扫描支持本机 DSH / Claude Code / Codex；本轮独立真实日志 oracle 仅覆盖 DSH，三种 runtime 的合成适配器/API 测试通过。真实日志只读；记录不含会话路径、会话 ID、正文、secret marker 或可还原 transcript 的样本。

## 验收门槛与结果

| 门槛 | 结果 | 证据 |
|---|---|---|
| Spec / plan | 部分 | spec 已纳入隔离 DSH-runtime 受控 provider 与 DSH 版本分层验收边界；隔离桌面宿主中的受控 retry 卡片和主题跟随已验收。Task 11 仍缺非空工具瀑布下的最新桌面窄窗验收；生产日志目标 retry 正例仍为 0。 |
| 重复问题发现 | 通过（独立 live oracle 限定 DSH） | 2026-12-30 最后复验发现 101 个 DSH 会话，其中 100 full、1 tail；coverage 报告 raw 6,934、opaque 1,270、truncated 40 与不完整 tail。 |
| DSH 工具失败分类 oracle | 通过 | 最后复验的 100 个完整会话中，独立读源 `tool/result` 得到 359 条明确失败，Blackbox 分类同为 359 条；总数、原生 source seq、session owner 三种差异均为 0。 |
| DSH retry 状态 oracle | 通过（仅说明现有样本） | 独立从原始 retry/activity 行检查 201 个可比候选；oracle 预期 `retry_started_no_activity` 命中 0，产品命中 0，差异 0。incomplete evidence 的 source seq/owner 差异也为 0。201 是检查数，不是命中数；真实日志没有目标正例。此项不作为父子合并后的完整 record key/status 结论。 |
| DSH 父子合并 oracle | 通过 | 9 个含重试的父会话共 1,573 条合并记录、4,717 个 phase/activity evidence；parent 和 catalog 指向且实际被合并的 child raw rows 均纳入。完整 `(run, session, retryId, turn, step, retry)` key、status、各阶段 evidence multiset 差异均为 0，缺失/重复/错误 owner/runtime/type/source seq 均为 0。合成测试覆盖 key/status/phase/seq/runtime/owner/run 变异。 |
| 脱敏 case | 通过 | 真实 DSH 结构事件中选取 1 条工具失败与 1 条 retry evidence；两份导出均不含来源路径/session ID，固定字节重复导出一致，权限 0600，并通过真实 CLI 在新位置离线 verify。 |
| retry 目标边界修复前后对照 | 通过（合成正例；真实正例未观察） | 固定事件序列为 scheduled → started → allowlisted `dsh-internal` raw → EOF。独立 fixture oracle 预期 1 次：修复前 `e001da8` 为 0，修复后 `986bf39` 为 1。真实 DSH 日志没有正例；该跨版本结果证明规则差异，不证明真实会话中已观察到修复收益。 |
| 隔离 DSH-runtime retry 样本 | 通过（修复前/候选/独立 oracle） | 使用本机安装的 DSH runtime、临时 profile/session 与 loopback-only provider；stub 首次返回可重试 503，第二次请求保持 pending。DSH 自己写出的同一份 JSONL 快照包含 1 次 schedule、1 次 started、started 后 0 次 assistant activity；`e001da8` 修复前命中 0，候选命中 1，独立 oracle 预期 1。共 2 次 loopback 请求，被拦截的非 loopback 网络操作为 0。未读取 provider 凭据、未改用户配置、未发外网请求；原始临时日志不纳入仓库。该受控样本不冒充真实 provider 或既有用户会话。 |
| snapshot 跨版本回归比较 | 通过（完整 cohort 可比；全量严格阻断） | 以 `e001da8` schema v1 为 baseline、候选源码提交 `7390ad1` 为 analyzer/comparator candidate。15 个 full 会话两版发现相同文件集，raw 均为 271；用 baseline 自身 decoder 重读后 opaque=0，验收专用投影后 comparator comparable=true、warnings=[]，4 个 tool-failure fingerprint 的 24 次观察均 unchanged；目标 pattern 两版都为 0。原始 v1 直接输入当前 comparator 会得到 `invalid_before_snapshot`。全量 101 个会话（100 full、1 tail）的 9 个 tool-failure fingerprint、361 次观察均 unchanged；但 opaque raw 1,270、truncated 40、tail 1 使 comparator 以 `coverage_incomplete` 阻断。全量模式差异仅作诊断。 |
| 本地 API 与插件挂载路径 | 通过 | API 参数、worker refresh、缓存清理、source allowlist、`/blackbox/api/case` 下载及固定错误响应自动测试通过。 |
| DSH 前缀可靠性路由 | 通过（当前源码自动测试） | `test/plugin.test.ts` 覆盖 `/blackbox/reliability`、宿主剥前缀后的 `/reliability`、可靠性页面脚本依赖与 `/blackbox/api/reliability` fixture 扫描。 |
| 主回放区实时布局 | 通过（Chromium 四种 viewport；桌面宽屏已现场确认） | 发现 `refreshStatic()` 更新 spans 后没有重新运行 `applyDensity()`，导致初始空状态下隐藏的瀑布在快照索引补齐或后续 live 更新后仍不可见。现已触发布局与执行流、最近事件、瀑布 renderer 重绘；窄屏保留会话对比，并通过“展开分析”访问 Token、阻塞归因和会话构成。Chromium 1280×720、390×844、390×600 与 390×480 均无横向溢出；390×480 的分析覆盖层不压缩回放区。当前桌面 DSH NEXT 上确认了非空真实会话的指标、工具瀑布、分析区和时间轴；最新 rc2 隔离桌面中，一份受控 retry 会话显示卡片，另一份含 4 次工具调用的合成演示会话显示非空瀑布和时间轴。最新桌面窄窗仍待验。 |
| 官方最新 DSH runtime 与桌面宿主 | 部分（rc2 CLI/认证/路由、桌面 retry/主题和宽屏瀑布通过；桌面窄窗未验） | 2026-12-30 直接查询官方 npm registry，`@deepseek-ai/dsh` 的 `latest` / `next` 均为 `0.4.0-rc.2`，`alpha` 为 `0.4.1-alpha.1`；Node engine 为 `^24.22.3 || >=26.13.1`。Node `24.22.3` 下在隔离 `HOME` / `DSH_HOME` 安装官方 CLI，通过官方插件管理器安装独立候选 tarball；未认证路由返回 401、token exchange 返回 303，认证首页和 `/blackbox/reliability` 返回 200。隔离 DSH Web profile 在 Chromium 中实际加载插件并渲染 bundled dashboard fixture；1280×720 下会话时长与指标、工具瀑布、分析区、会话对比入口、时间轴均可见。DSH `0.4.0-rc.2` 隔离桌面应用中，受控 retry-positive 会话在切换器可见并可打开，重试页签显示 1/1 条卡片；宿主明暗主题切换后插件同步变化。另一个合成演示会话在桌面显示 4 次工具调用的非空瀑布和时间轴。DSH 自带空会话在 390×844 与 390×480 的 Web profile shell 检查中，会话切换、对比入口、主回放区、指标和时间轴可见，但不含工具瀑布数据；最新桌面宿主中的非空窄窗仍待验。 |
| DSH runtime 声明范围 | 通过（清单与文档一致） | `integrations/dsh-plugin/package.json` 与中英文 README 统一声明 `>=0.2.0-rc.2 <0.3.0-0`、`0.3.0-rc.3`、`0.4.0-rc.2`。`.3-rc.3` 有 DSH NEXT 宿主现场记录；`.4-rc.2` 有隔离官方 CLI、插件安装、认证、路由和 Web 面板渲染 smoke；`.4-rc.1` 有窄屏与同源宿主主题变化验收。其它范围是兼容声明，不表示每个版本都分别跑过桌面 E2E。 |
| 本地包验收范围 | 通过（独立插件候选已本地提交） | 核心 `verify:pack` 从 tarball 安装并通过 CLI/API/静态资源冒烟；主仓 `plugin:pack` 构建 `private: true` 的 `dsh-agent-blackbox@0.1.1` 开发副本，且该 tarball 已由 DSH `0.4.0-rc.2` 插件管理器安装并运行。独立插件仓库候选 `dsh-agent-blackbox@0.3.0` 已同步主仓核心/页面、双语 README 与 runtime 范围；插件将核心构建产物内置，不依赖 `agent-blackbox-core` npm 包，manifest 声明的 peer dependency 是 `@deepseek-ai/dsh`。独立包测试 9/9、tarball 临时安装 smoke 通过，验证有效 `/api/retries` 和 `/api/reliability` 终态响应 shape。烟测在请求前将 DSH/Claude/Codex roots 指向临时空目录，不扫描真实会话。独立插件本地提交 `4ef9a5a`；验收 tarball SRI 为 `sha512-yW9aAPPGPO6dQixwkKWuOodtQDj3buTia6+dTRtG9yJgQUyfgA36Jy5pYu+e7FAnkXy3fZma+lGfWHyqNSdBVw==`。 |
| 当前运行中的 DSH UI | 部分通过（retry 卡片、主题和桌面宽屏非空瀑布可见；窄窗仍未验） | 当前桌面 DSH NEXT 为 `2.0.29-next` / runtime `0.3.0-rc.3`，已加载指向当前 worktree 的插件；AX/截图确认真实会话的指标、工具耗时瀑布、分析区和时间轴可见。隔离 DSH `0.4.0-rc.2` 桌面宿主安装独立插件 `0.3.0` 后，真实由 DSH runtime 写入的受控 retry-positive session 可在会话切换器找到并打开，重试页签显示 1/1 条卡片；宿主由浅色切到深色时插件也随之变化。该 retry sample 不含工具调用；另一个合成演示会话显示 4 次工具调用的非空瀑布和时间轴。Web profile fixture 另覆盖 1280×720 与 390×844/390×480 窄屏结构；这些 viewport 结果不替代最新 DSH 桌面窗口窄屏实测。 |
| 浏览器界面 | 通过（本机 Chrome 自动化验收） | 有头/无头浏览器均不改扩展设置；本轮用本机 Chrome 自动化实例分别检查 1280×900 与 390×844。可靠性页实际扫描本机 DSH/Claude Code/Codex 记录并显示 coverage；另用受控完整 coverage report 与 schema v2 快照，通过 Playwright `setInputFiles` 验证未确认时提示先确认、确认后可比较、替换快照会重置确认；选择快照后没有新增网络请求，390px 下 document/body 宽均为 390px、无横向溢出，页面未捕获到未处理异常。该交互测试使用网页 file input 自动注入文件，没有打开操作系统原生文件选择器；本机 Chrome 扩展的文件访问设置未修改。 |

## 自动验证

本轮已完成的门禁：

- `npm test` — 271/271 通过（包含 DSH_HOME 路径优先级、分页边界、主题提示同步、tooltip 更新、dashboard density 与 live projection 回归）。
- `npm run typecheck` — 通过。
- `npm run build` — 通过。
- `npm run verify:pack` — 通过：从 tarball 安装并完成 CLI、API 与静态资源冒烟。
- `npm run plugin:pack` — 通过：生成并验收当前仓库 `private` 本地插件开发包；它不是独立插件仓库的发布包。
- `node scripts/accept-evidence-regression-cross-version.ts` — 通过：baseline `e001da8` / candidate `7390ad1`，15 个完整会话可比；101 个会话全量集仍由 opaque raw 1,270、truncated 40、tail 1 正确阻断。
- `node scripts/accept-evidence-regression.ts` — 通过：本机 DSH retry oracle 检查 201 个可比候选，预期正例 0、产品正例 0、差异 0；101 个会话中 100 个完整、1 个 tail，raw 6,934、opaque 1,270、truncated 40。
- `node scripts/accept-dsh-controlled-retry.mjs` — 通过：最终门禁重跑结果为 `requests=2, scheduled=1, started=1, before=0, candidate=1, oracle=1, nonLoopbackNetworkAttempts=0`。
- `node scripts/accept-dsh-retries.ts` — 通过：101 个会话、2,858 组完整重试配对、1 组仅调度；父子合并 oracle 与真实 HTTP 查询差异均为 0，查询 p50 62.559 ms / p95 70.277 ms。
- 跨版本脚本中的固定边界对照 — 通过：独立 fixture oracle 预期 1，修复前 0、修复后 1。
- `git diff --check` — 通过。

修复 live-projection 测试 VM 对新增 `applyDensity()` 的缺失 mock 后，dashboard density 与 live projection 定向测试 9/9 通过。之前的失败由 VM 中未定义该函数触发，`liveTick()` 捕获异常后测试看见旧投影；不是生产实时投影回归。最新完整主仓 271 项测试、核心与本地插件打包均已通过；2026-12-30 另完成 DSH `0.4.0-rc.2` 隔离插件安装、Web-profile route/render smoke，以及 390×844 / 390×480 窄屏结构检查。独立插件仓库 `dsh-agent-blackbox@0.3.0` 已同步核心、通过 9/9 测试和 tarball smoke，并本地提交 `4ef9a5a`。隔离桌面宿主中的受控 retry 卡片、明暗主题同步和合成非空瀑布已实测；最新桌面窄窗下的非空工具瀑布仍未验收，整体候选不能标记通过。

独立 oracle 与脱敏导出入口：`scripts/accept-evidence-regression.ts`。脚本仅输出匿名 metrics；临时 case/snapshot 文件写入用户私有临时目录并设为 `0600`。真实 case 复制到新的临时目录后再由 CLI verify。

## 已知覆盖边界

2026-12-30 最后复验的 101 个 DSH 会话中，一个会话超过完整读取阈值；40 个事件被截断；6,934 条 raw 中，1,270 条 opaque/未识别。全量 snapshot 比较因此保守阻断。15 个完整会话子集已做真实跨版本比较且未见工具失败回归，但这批会话没有 retry-started-without-activity 模式；目标 retry 修复仍没有真实生产 DSH 命中样本。“没有被记录到”不能被当成“没有问题”。

生产 DSH 会话只读扫描仍无目标正例；这与隔离 runtime 样本分开报告。安全复现路径使用本机 DSH runtime 和只监听 loopback 的受控 provider，由 DSH 自己持久化 retry 事件，因此没有真实 provider 账单或用户会话中断。同一原生日志在修复前命中 0、candidate 与独立 oracle 命中 1，证明这条受控 DSH 持久化路径上的版本差异；不代表生产 provider 或历史用户会话已出现该模式。固定 fixture 对照、生产真实日志 oracle 与 coverage 阻断仍分别保留。当前 worktree 插件已加载到 DSH NEXT，主要回放区的会话时长、工具瀑布、分析区和时间轴已现场确认可见。最新 DSH `0.4.0-rc.2` 隔离桌面已实际显示 DSH runtime 写入的受控 retry 卡片，并确认明暗主题切换后插件跟随；另一个合成演示会话显示 4 次工具调用的非空瀑布和时间轴。Web profile 在 390×844 / 390×480 确认窄屏结构，但最新桌面宿主中的非空窄窗仍未覆盖。独立插件仓库候选 `dsh-agent-blackbox@0.3.0` 的本地提交、测试与 tarball 验收均完成。

浏览器调试面板未列入无错误结论。窄屏布局已在本机 Chrome 自动化实例按 390×844 viewport 实测，并由资源测试锁定关键断点；验收结论不包含 DevTools console-clean。
