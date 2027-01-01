# 本地证据到回归闭环验收

验收日期：2027-01-01（Asia/Shanghai）
分支：`feat/evidence-regression-loop`
候选范围：`agent-blackbox-core@0.3.1` 与独立插件 `dsh-agent-blackbox@0.3.1`。截至 2027-01-01 复查，registry latest 与 GitHub Release 已分别为两个包的 `0.3.0`；本轮是修复后的 `0.3.1`。`0.3.0` 的 GitHub Actions 发布已通过 OIDC 发布并生成 npm provenance；本轮继续使用现有 tag-triggered workflow。用户已决定在真实生产 retry-positive 尚未出现时照常发布，并在后续 issue 到来后补真实样本；该缺失作为已知限制记录，不再阻断发版。独立客户端应用不在范围内。
产品扫描支持本机 DSH / Claude Code / Codex；本轮独立真实日志 oracle 仅覆盖 DSH，三种 runtime 的合成适配器/API 测试通过。真实日志只读；记录不含会话路径、会话 ID、正文、secret marker 或可还原 transcript 的样本。

## 验收门槛与结果

| 门槛 | 结果 | 证据 |
|---|---|---|
| Spec / plan | 通过（已知限制单列） | spec 已纳入隔离 DSH-runtime 受控 provider 与 DSH 版本分层验收边界；隔离 RC2 桌面受控 retry 卡片、主题跟随和非空窄窗均已验收。Task 11 的窄窗样本是动态本机会话，不是受控 fixture；生产日志目标 retry 正例仍为 0，按用户决定作为后续 issue 驱动补验项。 |
| 重复问题发现 | 通过（DSH 专项扫描覆盖完整） | 2027-01-01 DSH 专项可靠性扫描改为在 worker 中完整读取：101 个会话均 full，raw 9,170，opaque、truncated、decoder issues、source integrity issues 均为 0；本机耗时约 81.3 秒。严格投影 marker：compaction summary 57、developer/message 24、model selection 184、approval asked/decided 各 61、image offload 259、compaction prune 242、goal change 200、session end-seed 123、delivery accepted 141、subagent descriptor 44、team member 22、team message queued/delivered 各 5、team task 20。普通会话浏览仍保留大文件尾读；该 DSH 专项结果不外推至 all-runtime 的 500-session 上限。 |
| DSH 工具失败分类 oracle | 通过 | 本轮 DSH 全量扫描中独立读源 `tool/result` 得到 359 条明确失败，Blackbox 分类同为 359 条；总数、原生 source seq、session owner 三种差异均为 0。 |
| DSH retry 状态 oracle | 通过（仅说明生产日志现有样本） | 独立从原始 retry/activity 行检查 1,619 个可比候选；oracle 预期 `retry_started_no_activity` 命中 0，产品命中 0，retry mismatch 0。incomplete evidence 的 source seq/owner 差异也为 0。1,619 是检查数，不是命中数；真实日志没有目标正例。此项不作为父子合并后的完整 record key/status 结论。 |
| 真实生产 retry-positive 正例 | 已知限制（按用户后续决定不阻断发版） | 当前生产 DSH 日志的 oracle 预期正例和产品正例均为 0。另在隔离 profile 发起的一次真实 provider 请求没有产生 retry schedule/start，也不属于生产会话证据。受控 DSH-runtime loopback 样本虽然 oracle/candidate 命中 1/1，但不能替代真实生产样本；有合适 issue/会话后再按 matching schedule/start key、started 后无同 key assistant activity 及独立 oracle 比对标准补验。 |
| DSH 父子合并与 HTTP oracle | 通过 | 9 个含重试的父会话共 1,573 条合并记录、1,572 条 activity evidence、4,717 条 evidence checked；parent 与 catalog 指向且实际被合并的 child raw rows 均纳入。完整 `(run, session, retryId, turn, step, retry)` key、status、各阶段 evidence multiset 差异均为 0，缺失/重复/错误 owner/runtime/type/source seq 均为 0。retry merge 重跑：101 sessions、260,824 records、48 个含 retry 会话、2,858 组 paired、1 组 scheduled-only、0 组 started-only；source/adapter attempt 均 3,326，source message 38,125、adapter message 38,182，产品 retry records 2,859（activity_observed 2,858、scheduled 1）。真实 HTTP 查询 oracle 预期/返回 1，status 200、ready 1，所有差异与错误均为 0；3 次查询 p50 66.722 ms / p95 95.442 ms。合成测试覆盖 key/status/phase/seq/runtime/owner/run 变异。 |
| 脱敏 case | 通过 | 真实 DSH 结构事件中选取 1 条工具失败与 1 条 retry evidence；两份导出均不含来源路径/session ID，固定字节重复导出一致，权限 0600，并通过真实 CLI 在新位置离线 verify。 |
| retry 目标边界修复前后对照 | 通过（合成正例；真实正例未观察） | 固定事件序列为 scheduled → started → allowlisted `dsh-internal` raw → EOF。独立 fixture oracle 预期 1 次：修复前 `e001da8` 为 0，当前候选 `92a9d08` 为 1。真实 DSH 日志没有正例；该跨版本结果证明规则差异，不证明真实会话中已观察到修复收益。 |
| 隔离 DSH-runtime retry 样本 | 通过（修复前/候选/独立 oracle） | 使用本机安装的 DSH runtime、临时 profile/session 与 loopback-only provider；stub 首次返回可重试 503，第二次请求保持 pending。DSH 自己写出的同一份 JSONL 快照包含 1 次 schedule、1 次 started、started 后 0 次 assistant activity；`e001da8` 修复前命中 0，候选命中 1，独立 oracle 预期 1。最终重跑为 2 次 loopback 请求、schedule/start 各 1、before=0、candidate=1、oracle=1，被拦截的非 loopback 网络操作为 0。未读取 provider 凭据、未改用户配置、未发外网请求；原始临时日志不纳入仓库。该受控样本不冒充真实 provider 或既有用户会话。 |
| snapshot 跨版本回归比较 | 通过（完整 cohort 可比；默认策略迁移单独标注） | baseline `e001da8` schema v1、candidate `92a9d08`。15 个 full 会话文件集合一致且身份在扫描期间未变化；schema 归一后 baseline raw/opaque=862/307、candidate=860/0，comparable=true、warnings=[]，6 个 tool-failure fingerprints 的 41 次观察 unchanged。101 会话中 baseline 仍按旧 tail policy 扫描（100 full / 1 tail）；候选 DSH reliability scan 改为 101 full。两种默认策略不同，因此该迁移对照以 coverage mismatch 标为不可比，不把 pattern delta 当作修复证据。对同一批稳定文件做两版 full-read acceptance comparison 后，两侧 raw=9,170、opaque/truncated/decoder/source integrity issues 均为 0；comparable=true、warnings=[]，记录 976 个 known catalog marker，9 个 fingerprint 的 430 次观察 unchanged；retry no-activity 两版均为 0/0。 |
| 本地 API 与插件挂载路径 | 通过 | API 参数、worker refresh、缓存清理、source allowlist、`/blackbox/api/case` 下载及固定错误响应自动测试通过。 |
| DSH 前缀可靠性路由 | 通过（当前源码自动测试） | `test/plugin.test.ts` 覆盖 `/blackbox/reliability`、宿主剥前缀后的 `/reliability`、可靠性页面脚本依赖与 `/blackbox/api/reliability` fixture 扫描。 |
| 主回放区实时布局 | 通过（Chromium 四种 viewport；RC2 桌面宽/窄窗） | `refreshStatic()` 现会触发布局、执行流、最近事件和瀑布 renderer 重绘；窄屏保留会话对比，并通过“展开分析”访问 Token、阻塞归因和会话构成。Chromium 1280×720、390×844、390×600 与 390×480 均无横向溢出，390×480 分析覆盖层不压缩回放区。RC2 桌面约 526 CSS px 窄窗显示动态本机会话的非空工具瀑布和时间线；DOM root/body 的 scrollWidth 与 clientWidth 均为 526，无页面级横向溢出。样本不是受控 fixture。 |
| 官方 DSH runtime 与宿主兼容 | 通过（最新 alpha Web 宿主已实测；RC2 桌面验收有效） | 2027-01-01 复查 npm dist-tags：`latest` / `next` 为 `0.4.0-rc.2`，`alpha` 为 `0.4.1-alpha.1`；两版 Node engine 均为 `^24.22.3 || >=26.13.1`。alpha 与 RC2 的官方 plugin compatibility evaluator 源码相同，alpha 与 RC2 的 DSH client module loader 入口也相同。Node `24.22.3` 下以隔离 `DSH_HOME` 和官方 alpha Web profile 安装独立候选 tarball，Blackbox 侧栏、面板和 reliability 页面实际加载；宿主从浅色切到深色后，面板保持跟随宿主并变为深色。DSH `0.4.0-rc.2` 隔离桌面宿主另已通过受控 retry-positive 1/1 卡片、桌面主题跟随和约 526 CSS px 动态窄窗瀑布/时间线验收。alpha 桌面实例没有单独验收，因此 alpha 证据限定为官方 Web profile，不能表述为 alpha 桌面 E2E。生产日志仍没有真实 retry-positive 样本。 |
| DSH runtime 声明范围 | 通过（开放下限与证据矩阵分开） | 核心集成与独立插件清单均声明 `engines.dsh: >=0.2.0-rc.2`、optional `peerDependencies: *`；DSH 优先按 `engines.dsh` 并以 `includePrerelease: true` 检查，peer 由宿主提供，npm 不尝试获取 prerelease-only 的 DSH 包。该下限不是未来版本逐一通过的保证。本轮核心 manifest 回归、独立插件 host test 与 packed manifest smoke 均确认字段一致。`0.3.0-rc.3` 有 DSH NEXT 桌面现场记录；`0.4.0-rc.2` 有隔离官方 CLI、插件安装、认证、路由及 Web/桌面 smoke；`0.4.1-alpha.1` 有隔离 Web profile tarball 安装、侧栏/路由/面板和浅深主题切换 smoke，未单独验收 alpha 桌面实例。 |
| 本地包验收范围 | 通过（候选均保留本地） | 核心 `verify:pack` 安装 13 MB `agent-blackbox-core@0.3.0-rc.1` tarball，并通过 CLI、API 与静态资源 smoke；主仓 private 插件开发包 `plugin:pack` 产物 771 KB。独立 `dsh-agent-blackbox@0.3.0` 同步本轮 manifest，测试 10/10、83-file tarball 安装 smoke 通过，验证 retry/reliability API、静态资源与开放兼容声明；测试 roots 指向临时空目录。核心运行代码验收基线为 `01bdded`，独立插件本地提交基线 `b490952`；本轮候选包 SRI 为 `sha512-e0tbEsFJ8fSLWk7Se5kPufqpBBA6optI2SZ18oGbo0tQKKaFvCqZKp0SEJcrMmpmxJhxVpaSuIip+SCGb6ECQQ==`。候选仅保留本地，不发布或推送。 |
| macOS 独立应用（不在本轮范围） | 不计入核心包 / 插件门禁 | 独立 app 的生命周期证据保留在历史 Task 14；本轮不建设客户端分发，也不要求签名、公证、自动更新或 XCTest。 |
| 当前运行中的 DSH UI | 部分通过（alpha Web 面板与主题通过；生产 retry 正例仍缺） | 当前桌面 DSH NEXT 为 `2.0.29-next` / runtime `0.3.0-rc.3`，已加载指向当前 worktree 的插件；AX/截图确认真实会话的指标、工具耗时瀑布、分析区和时间轴可见。隔离官方 DSH `0.4.1-alpha.1` Web profile 安装 standalone plugin tarball 后，Blackbox 侧栏与面板实际可用；宿主设为深色后，面板保持“跟随宿主”并同步为深色。独立 alpha 桌面实例未验收。隔离 RC2 桌面宿主中的受控 retry-positive 会话显示 1/1 卡片，主题跟随通过；约 526 CSS px 动态会话显示非空瀑布和时间线，页面无横向溢出。生产 DSH 日志没有目标 retry-positive 样本。 |
| 浏览器界面 | 通过（schema v3 Playwright file-input 复验） | 临时 Playwright 环境用内存生成的 schema v3 完整快照经网页 file input 导入：未确认时显示同会话确认提示，确认后准确显示 3→1、−2，并说明数量减少不代表修复。替换为 `some_sessions_unreadable` 的不完整 v3 快照后自动取消确认；重新确认仍因 coverage 不完整而阻断结论；清空会重置两个 input 和 checkbox。390×844 下 document/client/body/main 宽度均为 390px，比较区 366px，无横向溢出。没有添加仓库 fixture/script。 |

## 自动验证

本轮已完成的门禁：

- `npm test` — 312/312 通过（包含 DSH compaction / developer-message / model-selection、approval/image-offload/team marker schema 正反例、zstd 完整性、replace/source refs 保守拒绝、retry step 隔离、主题同步与 live projection 回归；team-marker 端到端定向复跑 20/20）。
- `npm run typecheck` — 通过。
- `npm run build` — 通过。
- `npm run verify:pack` — 通过：`agent-blackbox-core@0.3.0-rc.1` 的 13 MB tarball 从空项目安装并完成 CLI、API 与静态资源冒烟。
- `npm run plugin:pack` — 通过：生成并验收当前仓库 `private` 本地插件开发包；它不是独立插件仓库的发布包。
- 独立插件 `npm test` — 10/10 通过；`npm run verify:pack` — 通过：安装并 smoke 测试 83-file tarball，确认 `engines.dsh` 开放下限、optional peer wildcard、retry/reliability API 与静态资源。
- 本轮兼容策略 diff — 核心 DSH 清单测试通过；主仓与独立插件的中英文 README、CHANGELOG、验收记录、包清单和打包断言已对齐。
- `node scripts/accept-evidence-regression-cross-version.ts` — 通过：baseline `e001da8` / candidate `92a9d08`。15 会话 cohort 文件身份未变化，逐会话 native seq 对账后 comparable=true、warnings=[]；baseline raw/opaque=862/307、candidate=860/0。101 会话旧 baseline tail policy 与候选 full DSH scan 的覆盖策略不同，迁移对照标为不可比；同一 cohort 两版 full-read 后 raw=9,170、opaque/truncated/decoder/source integrity issues 均为 0，comparable=true、warnings=[]，记录 976 个 known catalog marker；9 个 fingerprint 的 430 次观察 unchanged。
- `node scripts/accept-evidence-regression.ts` — 通过：候选 DSH scan 为 101/101 full、raw 9,170、opaque/truncated/decoder/source integrity issues 均为 0。retry oracle 检查 1,619 个候选，预期正例 0、产品正例 0、retry mismatch 0。工具失败独立 oracle 与产品均为 359 条，所有差异 0。真实生产 retry-positive 正例缺失按用户决定列作已知限制，不阻断发版。
- `node scripts/accept-dsh-controlled-retry.mjs` — 通过：最终门禁重跑结果为 `requests=2, scheduled=1, started=1, before=0, candidate=1, oracle=1, nonLoopbackNetworkAttempts=0`。
- `node scripts/accept-dsh-retries.ts` — 通过：101 sessions、260,824 records、48 个含 retry 会话、2,858 组 paired、1 组 scheduled-only、0 组 started-only；source/adapter attempt 均 3,326，source message 38,125、adapter message 38,182，产品 retry records 2,859（activity_observed 2,858、scheduled 1）。父子合并 9 个会话、1,573 条记录、1,572 条 activity evidence、4,717 条 evidence checked；真实 HTTP 查询 oracle 预期/返回 1，status 200、ready 1，所有差异与错误均为 0；3 次查询 p50 66.722 ms / p95 95.442 ms。
- 跨版本脚本中的固定边界对照 — 通过：独立 fixture oracle 预期 1，修复前 0、修复后 1。
- `git diff --check` — 通过。

本轮源码测试 312/312 通过，typecheck、build、核心 tarball smoke、主仓插件打包和独立插件 tarball smoke 均通过。DSH 专项 reliability scan 在 worker 中完成 101/101 full、raw=9,170、opaque/truncated/decoder/source integrity issues=0，用时约 81.3 秒；普通会话浏览仍采用 fast-tail。跨版本 full-read comparison comparable=true、warnings=[]，记录 976 个 known catalog marker；严格投影的 schema/关系边界见下表及 `src/adapters/`。alpha `0.4.1-alpha.1` 的隔离 Web profile tarball、面板和主题切换验收通过；alpha 桌面宿主没有单独验收。retry merge 与 HTTP oracle 重跑全部通过；生产 retry oracle 检查 1,619 个候选，expected/product positives 与 mismatch 均为 0。按用户决定，生产 retry-positive 缺失作为已知限制随版本发布，后续收到 issue 时再补真实样本；客户端分发不属于本轮目标。

独立 oracle 与脱敏导出入口：`scripts/accept-evidence-regression.ts`。脚本仅输出匿名 metrics；临时 case/snapshot 文件写入用户私有临时目录并设为 `0600`。真实 case 复制到新的临时目录后再由 CLI verify。

## 已知覆盖边界

2027-01-01 的上一候选 `506bdf3` 仍使用 DSH reliability 尾读策略；该候选扫描 101 个会话（100 full / 1 tail），raw 6,898、opaque 80、truncated 0、decoder issues 0、source integrity issues 0，因此 coverage 不完整。当前候选 `92a9d08` 的 DSH 专项 reliability worker 对同一批稳定文件全量读取为 101/101 full、raw 9,170、opaque/truncated/decoder/source integrity issues 均为 0。跨版本 full-read comparator 为 comparable=true、warnings=[]，含 976 个 known catalog marker。普通会话浏览仍保留大文件尾读策略；上一候选的 tail 统计不代表当前 DSH 专项扫描覆盖。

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
