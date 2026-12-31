# 本地证据到回归闭环验收

验收日期：2027-01-01（Asia/Shanghai）
分支：`feat/evidence-regression-loop`
候选范围：`agent-blackbox-core@0.3.0-rc.1` 与独立插件 `dsh-agent-blackbox@0.3.0`；`npm view` 显示 registry latest 仍分别为 core `0.2.1`、plugin `0.2.0`。本轮仅本地验收，不创建 tag、不推送、不发布；独立客户端应用不在范围内。
产品扫描支持本机 DSH / Claude Code / Codex；本轮独立真实日志 oracle 仅覆盖 DSH，三种 runtime 的合成适配器/API 测试通过。真实日志只读；记录不含会话路径、会话 ID、正文、secret marker 或可还原 transcript 的样本。

## 验收门槛与结果

| 门槛 | 结果 | 证据 |
|---|---|---|
| Spec / plan | 部分 | spec 已纳入隔离 DSH-runtime 受控 provider 与 DSH 版本分层验收边界；隔离 RC2 桌面受控 retry 卡片、主题跟随和非空窄窗均已验收。Task 11 的窄窗样本是动态本机会话，不是受控 fixture；生产日志目标 retry 正例仍为 0。 |
| 重复问题发现 | 部分（默认产品扫描仍有 tail coverage blocker） | 2027-01-01 默认 tail policy 扫描 101 个会话（100 full、1 tail）：raw 6,898、opaque 80、truncated 0、decoder issues 0、source integrity issues 0。对同一批文件执行 acceptance-only full read 后为 101/101 full、raw 9,170、opaque 0、truncated 0、tail 0、source integrity issues 0。全量审计投影 marker：compaction summary 57、developer/message 24、model selection 184、approval asked 61 / decided 61、image offload 259、compaction prune 242、goal change 200、session end-seed 123、delivery accepted 141、subagent descriptor 44、team member 22 / message queued 5 / message delivered 5、team task 20。依赖完整前文与有序 surface 的 projection 在默认 tail 会话中保持 raw；full-read 的零 opaque 不能覆盖产品默认扫描的 1 个 tail session。 |
| DSH 工具失败分类 oracle | 通过 | 默认扫描中独立读源 `tool/result` 得到 359 条明确失败，Blackbox 分类同为 359 条；总数、原生 source seq、session owner 三种差异均为 0。 |
| DSH retry 状态 oracle | 通过（仅说明生产日志现有样本） | 独立从原始 retry/activity 行检查 1,619 个可比候选；oracle 预期 `retry_started_no_activity` 命中 0，产品命中 0，retry mismatch 0。incomplete evidence 的 source seq/owner 差异也为 0。1,619 是检查数，不是命中数；真实日志没有目标正例。此项不作为父子合并后的完整 record key/status 结论。 |
| 真实生产 retry-positive 正例 | 未满足（发版门槛阻断） | 当前生产 DSH 日志的 oracle 预期正例和产品正例均为 0。受控 DSH-runtime loopback 样本虽然 oracle/candidate 命中 1/1，但不能替代至少一条满足 matching schedule/start key、started 后无同 key assistant activity 且独立 oracle 与产品一致的真实生产会话。 |
| DSH 父子合并与 HTTP oracle | 通过 | 9 个含重试的父会话共 1,573 条合并记录、1,572 条 activity evidence、4,717 条 evidence checked；parent 与 catalog 指向且实际被合并的 child raw rows 均纳入。完整 `(run, session, retryId, turn, step, retry)` key、status、各阶段 evidence multiset 差异均为 0，缺失/重复/错误 owner/runtime/type/source seq 均为 0。retry merge 重跑：101 sessions、260,824 records、48 个含 retry 会话、2,858 组 paired、1 组 scheduled-only、0 组 started-only；source/adapter attempt 均 3,326，source message 38,125、adapter message 38,182，产品 retry records 2,859（activity_observed 2,858、scheduled 1）。真实 HTTP 查询 oracle 预期/返回 1，status 200、ready 1，所有差异与错误均为 0；3 次查询 p50 75.086 ms / p95 78.086 ms。合成测试覆盖 key/status/phase/seq/runtime/owner/run 变异。 |
| 脱敏 case | 通过 | 真实 DSH 结构事件中选取 1 条工具失败与 1 条 retry evidence；两份导出均不含来源路径/session ID，固定字节重复导出一致，权限 0600，并通过真实 CLI 在新位置离线 verify。 |
| retry 目标边界修复前后对照 | 通过（合成正例；真实正例未观察） | 固定事件序列为 scheduled → started → allowlisted `dsh-internal` raw → EOF。独立 fixture oracle 预期 1 次：修复前 `e001da8` 为 0，当前候选 `a3c1de9` 为 1。真实 DSH 日志没有正例；该跨版本结果证明规则差异，不证明真实会话中已观察到修复收益。 |
| 隔离 DSH-runtime retry 样本 | 通过（修复前/候选/独立 oracle） | 使用本机安装的 DSH runtime、临时 profile/session 与 loopback-only provider；stub 首次返回可重试 503，第二次请求保持 pending。DSH 自己写出的同一份 JSONL 快照包含 1 次 schedule、1 次 started、started 后 0 次 assistant activity；`e001da8` 修复前命中 0，候选命中 1，独立 oracle 预期 1。最终重跑为 2 次 loopback 请求、schedule/start 各 1、before=0、candidate=1、oracle=1，被拦截的非 loopback 网络操作为 0。未读取 provider 凭据、未改用户配置、未发外网请求；原始临时日志不纳入仓库。该受控样本不冒充真实 provider 或既有用户会话。 |
| snapshot 跨版本回归比较 | 通过（15 会话 cohort 可比；101 会话默认 coverage 仍阻断） | baseline `e001da8` schema v1、candidate `a3c1de9`。15 个 full 会话文件集合一致且 size/mtime/ctime/device/inode 在扫描期间未变化；baseline raw=862 / opaque=307、candidate raw=860 / opaque=0，comparator comparable=true、warnings=[]，6 个 tool-failure fingerprint 的 41 次观察 unchanged，目标 pattern 两版都为 0。默认 tail policy 下 101 会话仍以 `coverage_incomplete` + `coverage_mismatch` 阻断：baseline 6,934 raw / 1,270 opaque / 40 truncated / 1 tail，candidate 6,898 raw / 80 opaque / 0 truncated / 1 tail；9 个 fingerprint 的 361 次观察 unchanged，仅作诊断。acceptance-only full read 中两侧均为 raw 9,170、opaque/truncated/decoder/source integrity issues 均为 0；comparator comparable=true、warnings=[]，比较器记录 976 个 known catalog marker。full-read 的 9 个 fingerprint、430 次观察 unchanged；retry no-activity 两版均为 0/0。 |
| 本地 API 与插件挂载路径 | 通过 | API 参数、worker refresh、缓存清理、source allowlist、`/blackbox/api/case` 下载及固定错误响应自动测试通过。 |
| DSH 前缀可靠性路由 | 通过（当前源码自动测试） | `test/plugin.test.ts` 覆盖 `/blackbox/reliability`、宿主剥前缀后的 `/reliability`、可靠性页面脚本依赖与 `/blackbox/api/reliability` fixture 扫描。 |
| 主回放区实时布局 | 通过（Chromium 四种 viewport；RC2 桌面宽/窄窗） | `refreshStatic()` 现会触发布局、执行流、最近事件和瀑布 renderer 重绘；窄屏保留会话对比，并通过“展开分析”访问 Token、阻塞归因和会话构成。Chromium 1280×720、390×844、390×600 与 390×480 均无横向溢出，390×480 分析覆盖层不压缩回放区。RC2 桌面约 526 CSS px 窄窗显示动态本机会话的非空工具瀑布和时间线；DOM root/body 的 scrollWidth 与 clientWidth 均为 526，无页面级横向溢出。样本不是受控 fixture。 |
| 官方最新 DSH runtime 与桌面宿主 | 通过（RC2 latest/next 验收范围） | 2027-01-01（UTC 2026-12-31）复查官方 npm registry，`@deepseek-ai/dsh` 的 `latest` / `next` 仍为 `0.4.0-rc.2`，`alpha` 为 `0.4.1-alpha.1`；Node engine 为 `^24.22.3 || >=26.13.1`。Node `24.22.3` 下在隔离 `HOME` / `DSH_HOME` 安装官方 CLI，通过官方插件管理器安装独立候选 tarball；未认证路由返回 401、token exchange 返回 303，认证首页和 `/blackbox/reliability` 返回 200。隔离 DSH Web profile 在 Chromium 中实际加载插件并渲染 bundled dashboard fixture；1280×720 下会话时长与指标、工具瀑布、分析区、会话对比入口、时间轴均可见。DSH `0.4.0-rc.2` 隔离桌面应用中，受控 retry-positive 会话在切换器可见并可打开，重试页签显示 1/1 条卡片；宿主明暗主题切换后插件同步变化。桌面非空动态 Codex 会话在约 526 CSS px 下显示工具瀑布和时间线；DOM root/body 的 scrollWidth 与 clientWidth 均为 526，无页面级横向溢出。该动态样本不是受控 fixture。alpha `0.4.1-alpha.1` 不在本次逐版本验收范围。 |
| DSH runtime 声明范围 | 通过（清单与文档一致） | `integrations/dsh-plugin/package.json` 与中英文 README 统一声明 `>=0.2.0-rc.2 <0.3.0-0`、`0.3.0-rc.3`、`0.4.0-rc.2`。`.3-rc.3` 有 DSH NEXT 宿主现场记录；`.4-rc.2` 有隔离官方 CLI、插件安装、认证、路由和 Web/桌面渲染 smoke；`.4-rc.1` 的窄屏与同源宿主主题结果仅作历史 UI 记录，不属于当前逐版本兼容声明。其它范围是兼容声明，不表示每个版本都分别跑过桌面 E2E。 |
| 本地包验收范围 | 通过（候选均保留本地） | 核心 `verify:pack` 安装 13 MB `agent-blackbox-core@0.3.0-rc.1` tarball，并通过 CLI、API 与静态资源 smoke；主仓 private 插件开发包 `plugin:pack` 产物 771 KB。独立 `dsh-agent-blackbox@0.3.0` 已同步本轮 build，测试 9/9、83-file tarball 安装 smoke 通过，验证 retry/reliability API 与静态资源；测试 roots 指向临时空目录。核心最新提交 `a3c1de9`，独立插件最新提交 `9eaa040`；插件 SRI 为 `sha512-ZzVbJABNCEsQO5hiJDugK/O9pff6Fq5wrU+UrjevZS1y9NxJMAOzSn7xnsKjXtTvG23eo6oFMcHfujpL2zrgCw==`。候选仅保留本地，不发布或推送。 |
| macOS 独立应用（不在本轮范围） | 不计入核心包 / 插件门禁 | 独立 app 的生命周期证据保留在历史 Task 14；本轮不建设客户端分发，也不要求签名、公证、自动更新或 XCTest。 |
| 当前运行中的 DSH UI | 部分通过（桌面 UI 窄窗通过；真实生产 retry 正例仍缺） | 当前桌面 DSH NEXT 为 `2.0.29-next` / runtime `0.3.0-rc.3`，已加载指向当前 worktree 的插件；AX/截图确认真实会话的指标、工具耗时瀑布、分析区和时间轴可见。隔离 DSH `0.4.0-rc.2` 桌面宿主安装独立插件 `0.3.0` 后，DSH runtime 写入的受控 retry-positive session 显示 1/1 条卡片；宿主浅深色跟随已验。动态本地 Codex 会话在约 526 CSS px 下仍显示非空瀑布与时间线，root/body 横向尺寸均为 526px。此前的合成四工具演示与 Web 空会话检查各自保留为独立证据。生产 DSH 日志没有目标 retry-positive 样本。 |
| 浏览器界面 | 通过（schema v3 Playwright file-input 复验） | 临时 Playwright 环境用内存生成的 schema v3 完整快照经网页 file input 导入：未确认时显示同会话确认提示，确认后准确显示 3→1、−2，并说明数量减少不代表修复。替换为 `some_sessions_unreadable` 的不完整 v3 快照后自动取消确认；重新确认仍因 coverage 不完整而阻断结论；清空会重置两个 input 和 checkbox。390×844 下 document/client/body/main 宽度均为 390px，比较区 366px，无横向溢出。没有添加仓库 fixture/script。 |

## 自动验证

本轮已完成的门禁：

- `npm test` — 311/311 通过（包含 DSH compaction / developer-message / model-selection、approval/image-offload/team marker schema 正反例、zstd 完整性、replace/source refs 保守拒绝、retry step 隔离、主题同步与 live projection 回归；team-marker 端到端定向复跑 20/20）。
- `npm run typecheck` — 通过。
- `npm run build` — 通过。
- `npm run verify:pack` — 通过：`agent-blackbox-core@0.3.0-rc.1` 的 13 MB tarball 从空项目安装并完成 CLI、API 与静态资源冒烟。
- `npm run plugin:pack` — 通过：生成并验收当前仓库 `private` 本地插件开发包；它不是独立插件仓库的发布包。
- `node scripts/accept-evidence-regression-cross-version.ts` — 通过：baseline `e001da8` / candidate `a3c1de9`。15 会话 cohort 完整且文件身份未变化，逐会话 native seq 对账后 comparable=true、warnings=[]；baseline raw/opaque=862/307、candidate=860/0。默认 101 会话 baseline/candidate opaque=1,270/80、truncated=40/0、tail=1，仍以 coverage 不完整阻断。full-read 101 会话两侧均 raw=9,170、opaque/truncated/decoder/source integrity issues=0，comparable=true、warnings=[]，记录 976 个 known catalog marker；9 个 fingerprint 的 430 次观察 unchanged。
- `node scripts/accept-evidence-regression.ts` — oracle 一致：默认扫描 101 个会话（100 full / 1 tail），raw 6,898、opaque 80、truncated 0、decoder issues 0、source integrity issues 0；检查 1,619 个 retry 候选，预期正例 0、产品正例 0、retry mismatch 0。工具失败独立 oracle 与产品均为 359 条，所有差异 0。真实生产 retry-positive 正例缺失仍是单独的发版门槛阻断。
- `node scripts/accept-dsh-controlled-retry.mjs` — 通过：最终门禁重跑结果为 `requests=2, scheduled=1, started=1, before=0, candidate=1, oracle=1, nonLoopbackNetworkAttempts=0`。
- `node scripts/accept-dsh-retries.ts` — 通过：101 sessions、260,824 records、48 个含 retry 会话、2,858 组 paired、1 组 scheduled-only、0 组 started-only；source/adapter attempt 均 3,326，source message 38,125、adapter message 38,182，产品 retry records 2,859（activity_observed 2,858、scheduled 1）。父子合并 9 个会话、1,573 条记录、1,572 条 activity evidence、4,717 条 evidence checked；真实 HTTP 查询 oracle 预期/返回 1，status 200、ready 1，所有差异与错误均为 0；3 次查询 p50 75.086 ms / p95 78.086 ms。
- 跨版本脚本中的固定边界对照 — 通过：独立 fixture oracle 预期 1，修复前 0、修复后 1。
- `git diff --check` — 通过。

本轮源码测试 311/311 通过，typecheck、build、核心 tarball smoke、主仓插件打包和独立插件 83-file tarball smoke 均通过。跨版本脚本已完成：15-session cohort comparable=true、warnings=[]；完整读取 101 个稳定会话后两版均 raw=9,170、opaque/truncated/decoder/source integrity issues=0，comparable=true、warnings=[]，比较器记录 976 个 known catalog marker。严格投影覆盖 compaction summary 57、developer/message 24、model selection 184、approval asked/decided 各 61、image offload 259、compaction prune 242、goal change 200、session end-seed 123、delivery accepted 141、subagent descriptor 44、team member 22、team message queued/delivered 各 5、team task 20；projection 边界与关系检查见下表及 `src/adapters/`。默认产品策略仍扫描 101 个会话中的 100 个 full、1 个 tail，raw 6,898、opaque 80，因此完整读取不能掩盖默认窗口的 tail coverage blocker。retry merge 与 HTTP oracle 重跑全部通过；生产 retry oracle 检查 1,619 个候选，正例 / 产品命中 / mismatch 均为 0。真实生产 retry-positive 正例仍缺，是唯一未满足的发版门槛；受控 DSH runtime 正例不能替代。客户端分发不属于本轮目标。

独立 oracle 与脱敏导出入口：`scripts/accept-evidence-regression.ts`。脚本仅输出匿名 metrics；临时 case/snapshot 文件写入用户私有临时目录并设为 `0600`。真实 case 复制到新的临时目录后再由 CLI verify。

## 已知覆盖边界

2027-01-01 的默认扫描发现一个大于 fast-tail 阈值的会话。默认产品扫描为 101 个会话（100 full / 1 tail）、raw 6,898、opaque 80、truncated 0、decoder issues 0、source integrity issues 0；tail=1 仍使产品 coverage 不完整。对同一批稳定文件全量读取后，101/101 full、raw 9,170、opaque 0、truncated 0、tail 0、decoder/source integrity issues 0。跨版本 full-read comparator 为 comparable=true、warnings=[]，含 976 个 known catalog marker。完整读取结果不能代替默认产品扫描的覆盖结论。

全量读取中通过严格 schema / 上下文审计的新增 catalog marker 如下。投影结果只保存 type 与原生 seq，不留下嵌套敏感字段；同一个 type 的任何记录错形或关系不成立时整类保持 opaque。

| 事件族 | 全量记录 | 投影门槛 |
| --- | ---: | --- |
| `compaction/prune` | 242（242/242 关系匹配） | `shadowedRange` 与 `shadowedSeqs` 必须等于当前 surface 中连续 span；紧邻下一条 surface event 必须 replace 同一 range，并以 `sourceEventSeqs` 引用 shadowed span。 |
| `goal/change` | 200 | snapshot / clear 变体分别通过闭合嵌套 goal/ref、blocked reason 和字段类型校验；目标文字与身份不进入 marker。 |
| `subagent/descriptor` | 44 | 按 `continuable` / `one-shot` 区分 schema，嵌套 tool restriction 也使用闭合字段 allowlist；persona、label、provider/model 等值不进入 marker。 |
| `team/task` | 20 | version 2 的 task 对象、状态枚举与 string arrays 逐层校验；team、owner、task 描述和 scope 值不进入 marker。 |

同一全量 audit 还投影了 `compaction/summary` 57、`developer/message` 24、`model/selection` 184、`approval/asked` 61、`approval/decided` 61、`image/offload` 259、`session/end-seed` 123、`session-log-deepseek/delivery-accepted` 141，以及 `team/member` 22、`team/message/queued` 5、`team/message/delivered` 5。审批与图片 offload 经过完整有序上下文校验；queued / delivered 独立标记，不推断二者配对或实际送达。model selection 只留下脱敏类型与原生 seq，不生成模型 activity。未知 raw 和完整上下文不足的记录继续阻断 coverage。真实生产 retry-positive 仍无正例，受控 retry 样本不替代该门槛。

生产 DSH 会话只读扫描仍无目标 retry-positive；这与隔离 runtime 样本分开报告。受控路径使用本机 DSH runtime 和 loopback-only provider，由 DSH 自己持久化 retry 事件；修复前命中 0，candidate 与独立 oracle 命中 1。这只证明受控持久化路径上的规则差异，不代表生产 provider 或历史用户会话已出现该模式。当前 DSH NEXT `2.0.29-next` / runtime `0.3.0-rc.3` 与官方 npm `latest` / `next` `0.4.0-rc.2` 的 UI 证据分别保留；后者隔离桌面已显示 DSH runtime 写入的 1/1 retry 卡片并跟随主题，约 526 CSS px 下非空瀑布和时间线也已现场确认。该窄窗样本是动态本机会话，不是受控 fixture。独立插件 `0.3.0` 候选已本地同步、提交和通过 tarball smoke。客户端分发、签名、公证与自动更新不属于本轮门槛。

浏览器调试面板未列入无错误结论。窄屏布局已在本机 Chrome 自动化实例按 390×844 viewport 实测，并由资源测试锁定关键断点；验收结论不包含 DevTools console-clean。
