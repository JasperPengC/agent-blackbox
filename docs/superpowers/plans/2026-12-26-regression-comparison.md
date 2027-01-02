# 可靠性前后回归比较实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 导出匿名稳定的可靠性 snapshot，比较 baseline/candidate 的可观察模式变化，并可将增长作为可选门禁。

**Architecture:** 核心 snapshot/compare 函数与 CLI 共用 reliability pattern fingerprint；Web 端只在浏览器读取本地文件并执行同口径纯函数，不上传 snapshot。Case verification 是固定分类回归，snapshot comparison 是真实本机数据变化，两者结果分开展示。

**Tech Stack:** TypeScript、Node 原生 crypto/fs/test、原生 JavaScript File API。

**Spec:** `docs/superpowers/specs/2026-12-26-regression-comparison.md`

## Global Constraints

- Snapshot 不含 source file、项目、session ID、seq、payload、时间或错误正文。
- 只报告可观察 count/session count 变化；不推断原因，不宣称“已修复”。
- Coverage 不兼容时标记不可比；不可比不可通过 `--fail-on-increase` 被静默当作无增长。
- 不含 session refs 的 snapshot 无法证明两份数据来自同一会话集合；必须让调用者明确确认。
- snapshot 文件写入 0600 且不覆盖；compare 输入只读；浏览器比较不上传文件内容。
- 不增加运行时依赖；不推送或发版。

---

### Task 1: 稳定 snapshot 与 diff 函数（TDD）

**Files:**
- Modify: `src/reliability.ts`
- Test: `test/reliability.test.ts`

**Interfaces:**
- `toReliabilitySnapshot(report: ReliabilityReport): ReliabilitySnapshot`
- `compareReliabilitySnapshots(before: unknown, after: unknown): ReliabilityComparison`
- Comparison kinds: `new | increased | decreased | unchanged | not_observed`。

- [x] **Step 1: 写 snapshot/diff 失败测试。**
  手写 before/after patterns：新增、增长、减少、相等、消失各一项；断言 before/after count、delta、coverage warning 和稳定排序。
- [x] **Step 2: 验证 RED。**
  运行 `node --test test/reliability.test.ts`；预期 snapshot/compare 导出缺失。
- [x] **Step 3: 实现严格 schema 和稳定格式。**
  只取 fingerprint、kind、allowlisted dimensions、occurrenceCount、sessionCount、repeated、coverage；拒绝负数、非整数、未知 schema、过大数组和重复 fingerprint。
- [x] **Step 4: 增加隐私与 coverage tests。**
  两个不同临时 source path、相同事件集必须生成逐字节一致 snapshot；修改 partial/skipped coverage 需产生不可比 warning。
- [x] **Step 5: 重跑纯函数测试。**
  `node --test test/reliability.test.ts` 全过后继续。

### Task 2: CLI snapshot / compare 子命令（TDD）

**Files:**
- Modify: `src/cli.ts`
- Create: `test/reliability-cli.test.ts`

- [x] **Step 1: 写 snapshot 和 exit-code subprocess tests。**
  覆盖 JSON snapshot 可重读、compare `--json`、增长 + `--fail-on-increase` 返回 1、无增长返回 0、schema/coverage 不可比返回 2、目标已存在拒绝覆盖。
- [x] **Step 2: 验证 RED。**
  运行 `node --test test/reliability-cli.test.ts`，确认命令尚未实现。
- [x] **Step 3: 实现 `blackbox reliability snapshot --out`。**
  用既有 scan options 生成 snapshot；序列化 canonical JSON + newline，通过 exclusive 0600 atomic write 保存。
- [x] **Step 4: 实现 `blackbox reliability compare --before --after`。**
  校验两个只读输入，文本输出展示 only observation count changes；JSON 输出结构稳定。`--fail-on-increase` 只对 coverage-compatible comparison 执行上述 exit code contract。
- [x] **Step 5: 重跑 CLI 与核心用例。**
  运行 `node --test test/reliability-cli.test.ts test/reliability.test.ts test/case-cli.test.ts`。

### Task 3: 页面 snapshot 下载与本地比较

**Files:**
- Modify: `web/reliability.html`, `web/reliability.js`
- Test: `test/reliability-view.test.ts`, `test/static-assets.test.ts`

- [x] **Step 1: 写纯前端 comparison model 测试。**
  对照核心函数的新增、增长、减少、未观察到和 coverage 不可比结果；测试 malformed snapshot 错误态。
- [x] **Step 2: 验证 RED。**
  运行 `node --test test/reliability-view.test.ts test/static-assets.test.ts`。
- [x] **Step 3: 实现下载与文件选择。**
  “下载当前快照”从已加载 report 构造 snapshot Blob；before/after inputs 用 `File.text()` 本地解析并调用 view model，不发 fetch 请求。
- [x] **Step 4: 浏览器与本地比较验收。**
  本机 Chrome 在 1280×900 与 390×844 viewport 检查比较区和窄屏布局。实际下载匿名 snapshot，以网页 file input 选择两份快照并确认没有网络请求；不完整 coverage 阻断结论，格式错误文件显示提示，清空操作恢复初始状态。实际从 DSH evidence 下载 schema v1 脱敏 case，并确认文件不含本机 home 路径。窄屏页面无横向溢出；Playwright 未捕获未处理异常。Playwright `setInputFiles` 验证网页 file input，但未打开操作系统原生文件选择器；未读取 DevTools console。

### Task 4: 真实 DSH 扫描与整链验收

- [x] **Step 1: 在可靠性 scanner 与 snapshot 功能可运行后，立刻对真实 DSH 取匿名 baseline snapshot。**
  只保存在临时目录，不提交；记录 aggregate coverage 与 counts。不要在产品功能尚不可运行时要求 baseline。实际 baseline/candidate 同属当前 build，不代表跨版本验收。
- [x] **Step 2: 从真实 retry evidence 生成 case 并 verify，再扫描 candidate snapshot。**
  将真实 case 复制到新目录后 verify；确认用例 assertion 未漂移、snapshot 不含路径和 session ID、coverage 不兼容时 compare 阻断结论且不宣称根因或修复。
- [x] **Step 3: 使用 synthetic baseline/candidate 明确验证 fail-on-increase 门禁。**
  记录 0/1/2 退出码和可比性行为；任何差异修复后补回归再重跑。
- [x] **Step 4: 跑完整交付门禁。**
  `npm test`、`npm run typecheck`、`npm run build`、`npm run verify:pack`、`npm run plugin:pack`、`git diff --check` 全通过；README 中英文、CHANGELOG 中英文与 acceptance 文件同步，再本地提交。

### Task 5: 收紧比较信任边界并复验 DSH cohort

- [x] **Step 1: 复现同 coverage 计数无法证明同一会话集合。** 默认比较必须返回 `session_set_unverified`；调用者确认后才进入 coverage 门禁，确认状态在网页替换快照时重置。
- [x] **Step 2: 区分已知内部遥测和 opaque raw。** 保留 raw 总数，新增 opaqueRawEvents；只允许明确的 DSH `dsh-internal` 标记排除在 opaque coverage 外，schema 升至 v2。未知 raw、截断、decoder issue、partial、skipped 继续阻断。
- [x] **Step 3: 核对 retry_started_no_activity 边界。** 已知内部遥测（包括隐藏 LLM request 类型）不是 agent activity，也不构成未知证据；未知 raw 与诊断缺口继续阻止 provisional 观察。
- [x] **Step 4: 对真实 DSH 完整 coverage 子集导出临时 schema v2 baseline/candidate。** 核对两次同 build、同一会话集合的扫描可比较且模式不变；全量日志中不完整覆盖仍必须阻断。仅记录匿名聚合 metrics，不保存或提交 snapshot/session refs，也不声称跨版本修复验收。
- [x] **Step 5: 重跑自动、CLI、真实会话与浏览器验收。** 已更新 spec、README 中英文与 acceptance；`npm test`、typecheck、build、核心包安装/API 冒烟、DSH 插件打包、独立真实 DSH oracle、Chrome 1280×900/390×844 本地比较交互验收及 `git diff --check` 均通过，随后仅作本地提交，不推送或发版。

### Task 6: 真实 DSH 跨版本验收

- [x] **Step 1: 固定修复前后代码版本和 cohort。** 以 `e001da8` 为 v1 baseline、当前工作树为 v2 candidate；两个 analyzer 使用同一临时 symlink root，逐项校验发现的 session file set 与扫描期间 size/mtime 稳定。
- [x] **Step 2: 实测完整 cohort 并保守审计旧 raw。** 15 个 full 会话两版均发现同一批文件、raw 271；使用 `e001da8` 自身 decoder 重读全部 raw，opaque 为 0，再仅为验收将旧 v1 snapshot 投影为 v2。产品 comparator 原样接收 v1 时仍返回 `invalid_before_snapshot`。
- [x] **Step 3: 实测全量日志并验证 coverage 门禁（先前复验批次）。** 当时扫描 100 个会话（99 full、1 tail）的全量 diagnostic comparison 显示 9 个 tool-failure fingerprints、361 次观察均 unchanged；因 opaque raw 1,267、truncated 40、tail 1，comparison 必须不可比。最新计数见 Task 13 和 acceptance；pattern diff 只作诊断，不宣称修复效果。
- [x] **Step 4: 核对目标模式的真实数据边界。** 真实 oracle 检查 201 个可比候选，预期正例 0、产品正例 0、差异 0；15 会话完整 cohort 与全量日志均无目标模式。固定 scheduled→started→allowlisted internal raw→EOF fixture 的独立预期为 1，`e001da8` 修复前为 0、`986bf39` 修复后为 1。真实日志没有触发该修复，fixture 结果不代表真实收益。
- [x] **Step 5: 更新文档并完成门禁。** 已同步 spec、README 中英文、CHANGELOG 中英文和 acceptance；跨版本脚本、270/270 测试、typecheck、build、核心包安装/API 冒烟、DSH 插件打包和 `git diff --check` 均通过，随后只做本地提交，不推送或发版。

### Task 7: 明确无真实正例时的候选验收门槛

- [x] **Step 1: 盘点安全复现路径。** 现有 DSH 会话保持只读。确认可用独立临时 DSH runtime、仅 loopback 受控 provider 产生由 DSH 实际写出的 retry 日志；不调用外部 provider、不读 provider 凭据、不改用户 profile。
- [x] **Step 2: 让生产日志 oracle 分开报告 checked / expected positive / product positive（先前复验批次）。** 当时扫描 100 个会话（99 full、1 tail）后分别记录 201 / 0 / 0，mismatch=0；raw 6,919、opaque 1,267、truncated 40，全量 incomplete coverage 仍阻断。最新计数见 Task 13 和 acceptance；此项仅描述既有生产日志覆盖。
- [x] **Step 3: 验证隔离 DSH-runtime 样本的修复前后版本。** 更新超时取消、worktree 保留清理与 fail-closed 网络 guard 后重跑通过：同一份 DSH 原生日志在 `e001da8` 修复前为 0、candidate 为 1、独立 oracle 为 1；2 次 loopback 请求，被拦截的非 loopback 网络操作为 0。临时目录与基线 worktree 已清理。此受控结果与生产日志 oracle 分开报告。
- [x] **Step 4: 在不打断用户会话的条件下验收当前 DSH UI。** DSH NEXT 中可靠性路由已实际打开并完成扫描；覆盖范围可见，工具失败 evidence 可跳回真实 DSH `.zstd` 会话和对应事件序号。隔离 DSH `0.4.0-rc.2` 桌面后来已通过受控 retry-positive 卡片、主题跟随和约 526 CSS px 动态非空瀑布/时间线验收，详见 Task 11；动态窄窗会话不是受控 fixture，生产日志仍没有真实 retry-positive 样本。
- [x] **Step 5: 同步候选门槛文档并运行当时的完整检查。** README、spec、plan、acceptance 和 changelog 已同步；受控 DSH-runtime 修复前后与独立 oracle、生产日志 oracle、固定 cohort 跨版本 oracle、插件 UI 路由测试、270 项测试、typecheck、build、核心包安装/API 冒烟、插件打包和 `git diff --check` 均通过。Chrome 已验收候选可靠性 UI 与窄屏。当时 DSH NEXT 的 retry 卡片、宿主主题和桌面窄窗口尚未覆盖；后续证据统一记录在 Task 11、Task 13 和 acceptance。本地候选不创建 tag、不推送、不发布。

### Task 8: DSH 插件路由与 live UI 验收

- [x] **Step 1: 在插件宿主测试中覆盖可靠性 HTML、完整脚本依赖、API 与 prefix-stripped URL。** 自动化均通过；这证明当前源码 handler 能正确挂载，不替代运行中 DSH 的宿主集成验收。
- [x] **Step 2: 完成最新 DSH 桌面宿主验收。** DSH NEXT `2.0.29-next` / runtime `0.3.0-rc.3` 的可靠性路由、coverage 与事件跳转已现场验证。最新 DSH `0.4.0-rc.2` 隔离桌面宿主已实际打开 DSH runtime 写入的 retry-positive 会话，并显示 1/1 retry 卡片；宿主明暗主题切换时插件同步变化。桌面还验证了合成演示会话与约 526 CSS px 窄窗下的动态非空会话。切换器分页用 306 个 DSH-only fixture 证明全局 300 条以外的旧会话可在第二页找到。动态窄窗样本的 root/body scrollWidth 与 clientWidth 均为 526，没有页面级横向溢出；该样本不是受控 fixture。

### Task 9: 核对并验证最新 DSH runtime 兼容性

- [x] **Step 1: 直接核对 npm registry tags 与 engine。** 2026-12-29 官方 registry `latest` / `next` 均为 `@deepseek-ai/dsh@0.4.0-rc.2`；Node engine 为 `^24.22.3 || >=26.13.1`。
- [x] **Step 2: 收紧插件支持范围并同步文档。** package manifest 与中英文 README 对齐为原 `0.2.x` 范围、现场宿主验证的 `0.3.0-rc.3` 和最新 `0.4.0-rc.2`；不再把未经逐版本验证的 prerelease 全线写成已支持。
- [x] **Step 3: 用最新官方 DSH CLI/Web profile 做隔离插件 E2E。** Node `24.22.3` 下通过官方插件管理器安装 packed tarball；未认证路由 401、token exchange 303，认证后的首页和 Blackbox route 均 200。隔离 Web profile 在 Chromium 中实际渲染打包插件的 dashboard fixture，1280×720 下会话指标、工具瀑布、分析区、对比入口和时间轴可见；另用 DSH 自带空会话检查 390×844 与 390×480 窄屏结构及时间轴。空会话没有工具调用数据；RC2 桌面 retry 卡片、主题跟随与合成非空瀑布的另行验收见 Task 11。
- [x] **Step 4: 修复受控 retry 验收的 DNS Resolver 网络保护。** 对 `node:dns` 与 `node:dns/promises` Resolver 原型上的查询方法一并安装阻断器；2026-12-28 重跑完整受控 runtime acceptance 通过：`requests=2, scheduled=1, started=1, before=0, candidate=1, oracle=1, nonLoopbackNetworkAttempts=0`。临时目录与 baseline worktree 已清理。
- [x] **Step 5: 修复已显示主题提示的同步并加回归。** DSH 改变主题时已显示的 tooltip 立即更新；主题与 tooltip 定向测试通过。RC2 隔离桌面宿主中已确认浅色到深色切换后插件同步；桌面非空窄窗结果由 Task 11 单独记录。
- [x] **Step 6: 运行最终全门禁、复核 diff 并本地提交。** `npm test` 270/270、typecheck、build、`verify:pack`、`plugin:pack` 与受控 retry oracle 均通过：`requests=2, scheduled=1, started=1, before=0, candidate=1, oracle=1, nonLoopbackNetworkAttempts=0`。文档 diff 已复核并随本地提交完成；独立插件仓库的发布产物不属于本仓库的 `plugin:pack` 验收。保持本地，不推送、不打 tag、不发布。
- [x] **Step 7: 刷新最新 DSH rc2 候选证据并同步本地文档。** 2026-12-29 registry 核对发现 `latest` / `next` 从 rc1 前进到 `0.4.0-rc.2`；更新插件 peer range、回归断言、中英文说明，并在 Node `24.22.3` 下重新安装插件 tarball，验收认证路由、1280×720 fixture 与 390×844 / 390×480 空会话布局。修正预期值后全套 270 测试、typecheck、build、核心包 smoke、插件包构建和受控 retry oracle 均通过；本次文档与 manifest 更新单独本地提交，保持不推送、不发布。

### Task 10: 修复主回放 UI 信息区缺失与窄屏可用性

- [x] **Step 1: 复现瀑布未显示及中央空白。** 真实桌面页面有工具调用但 `.wf-pane` 仍隐藏；追踪到 `refreshStatic()` 更新 spans 后未调用 `applyDensity()`，快照索引补齐与后续 live 更新都可能保留初始空态。
- [x] **Step 2: 修复状态刷新和窄屏区域入口。** 刷新后重新计算密度并安排执行流、最近事件和瀑布渲染；窄屏保留对比入口，为曲线、阻塞归因和会话构成提供展开分析入口；增加时间轴空间并平衡窄屏执行流/瀑布高度，矮屏展开分析改为覆盖层以免挤压瀑布。
- [x] **Step 3: 建立状态边界回归并实测 Chromium。** 3 个实际函数 VM 回归覆盖空→有、有→空和 agent 数变化；先红后绿。1280×720、390×844、390×600 与 390×480 浏览器验收均无横向溢出；390×844 瀑布列表约 165px，分析展开后约 73px，时间轴 73px。390×480 的分析覆盖层不压缩回放区，关闭时瀑布约 59px、时间轴 57px。
- [x] **Step 4: 修正实时投影测试 VM 对新依赖的 mock，重跑完整门禁。** 先前 6 项测试失败是 VM 未 mock 新增的 `applyDensity()`，异常被 `liveTick()` 捕获；补 mock 后 dashboard density + live-projection 定向测试 9/9 通过，完整 `npm test` 270/270、typecheck、build 通过。
- [x] **Step 5: 将当前 worktree 插件实际挂入桌面 DSH，验收真实回放与窄屏 Chromium 布局，并完成门禁。** DSH 桌面现场确认会话时长与指标、工具耗时瀑布、分析区和时间轴可见；Chromium 覆盖 1280×720、390×844、390×600 与 390×480，无横向溢出且矮屏分析覆盖层不压缩回放区。RC2 桌面中另确认受控 retry 卡片、宿主主题同步，以及约 526 CSS px 下动态非空瀑布/时间线和无页面级横向溢出。动态窄窗样本不是 fixture。完整测试、构建、打包与受控 retry oracle 均通过；只做本地提交，不推送、打 tag 或发布。

### Task 11: 将受控 retry 正例接入隔离 DSH UI 验收

**Goal:** 让 DSH 自己持久化的 loopback-only retry 正例在隔离 DSH UI 中真实显示，并核对非空窄屏瀑布、宿主主题变化和候选卡片；不读取或改动用户 profile/session。

- [x] **Step 1: 扩展受控 harness 的隔离产物模式。** `--prepare-ui` 在临时目录保留 DSH zstd session 与独立 profile；正常 CLI oracle 默认仍清理临时数据。验证器额外 fail-closed 要求唯一 `user/message` 具有 RC2 所需 `id` 和 `role`，确保桌面宿主能打开测试历史。
- [x] **Step 2: 用当前 `latest`/`next` DSH profile 安装主仓候选 tarball。** DSH `0.4.0-rc.2` 隔离桌面实际打开新生成的 retry-positive session，重试页签显示 1/1 条卡片，与 CLI oracle 的 1 次命中一致；独立插件包另由 Task 12 通过 tarball 做 API/静态资源 smoke。
- [x] **Step 3: 对最新 DSH 桌面中的非空会话验证窄窗。** 隔离 DSH `0.4.0-rc.2-29eaced` Harness Dev 桌面宿主中，约 526 CSS px 窄窗仍显示动态本机会话的非空工具瀑布与时间线；DOM root/body 的 scrollWidth 与 clientWidth 均为 526，没有页面级横向溢出。该会话是持续增长的本地 Codex 会话，不是受控 fixture；合成四工具演示、Web 空会话和受控 retry-positive 卡片继续分别报告，不互相替代。
- [x] **Step 4: 验证当前官方 DSH 的宿主主题变化。** DSH `0.4.0-rc.2` 隔离桌面 profile 中已打开的插件在宿主浅色/深色切换后同步变化；已显示主题提示的文案同步由回归测试覆盖。Web profile 与桌面宿主结果分别记录，不互相替代。
- [x] **Step 5: 保存匿名证据并记录边界。** 记录了宿主版本、卡片/主题结果和布局边界；隔离 retry session 与合成 fixture 留在临时目录供本机复看，原始 session、路径和会话标识均未纳入仓库，真实用户 profile 未参与验收。

### Task 12: 同步并验证独立 DSH 插件候选包

- [x] **Step 1: 在独立插件仓库的本地 feature worktree 中同步主仓候选 core/web。** 保留独立仓库宿主入口和 package identity；候选版本按已发布 `0.2.0` 的新增功能升级为 `0.3.0`，peer range 精确声明已验版本。
- [x] **Step 2: 同步双语 README / CHANGELOG 和独立包回归测试。** 明确内置核心版本、兼容范围、retry/reliability/UI 功能，并记录 RC2 桌面 retry 卡片、主题跟随和约 526 CSS px 动态非空瀑布/时间线窄窗实测。
- [x] **Step 3: 运行独立包完整测试与 tarball 安装 smoke。** 独立包 `npm test` 9/9 通过；`npm run verify:pack` 解包 80 个文件并从 tarball 安装，检查宿主入口、静态资源、有效 `/api/retries` 与 `/api/reliability` 终态响应 shape。两项测试均把 DSH/Claude/Codex runtime roots 指向临时空目录，不扫描真实会话；独立复审通过。候选 tarball SRI 为 `sha512-yW9aAPPGPO6dQixwkKWuOodtQDj3buTia6+dTRtG9yJgQUyfgA36Jy5pYu+e7FAnkXy3fZma+lGfWHyqNSdBVw==`。
- [x] **Step 4: 本地提交独立插件候选变更。** 核心同步提交为 `4ef9a5a`，位于 `feat/sync-v0.3.0`；未推送、未打 tag、未发布。

### Task 13: 汇总本地候选门禁并同步文档

- [x] **Step 1: 按当前官方 dist-tags 重查 DSH registry 和 Node engine。** 2026-12-31 `npm view` 结果：`latest` / `next` 均为 `0.4.0-rc.2`，`alpha` 为 `0.4.1-alpha.1`；rc2 engine 为 `^24.22.3 || >=26.13.1`。本轮只把 rc2 作为 latest/next 的已验版本，alpha 不纳入兼容声明。
- [x] **Step 2: 完整重跑主仓门禁。** `npm test` 276/276、typecheck、build、core tarball smoke、主仓插件打包、独立插件测试 9/9 与 80-file tarball smoke、跨版本 cohort oracle、生产 DSH retry oracle、受控 retry oracle、父子合并 retry oracle 和 `git diff --check` 均通过；全量 comparator 按 opaque/truncated/tail coverage 保持 `coverage_incomplete` 阻断。最新 retry oracle 检查 201 个可比候选，expected/product positives 为 0/0；受控 oracle `requests=2, scheduled=1, started=1, before=0, candidate=1, oracle=1, nonLoopbackNetworkAttempts=0`；3 次 retry 查询 p50 58.485 ms、p95 68.515 ms。
- [x] **Step 3: 更新 README、spec、plan 与 acceptance。** 文档区分已通过、coverage 阻断和生产真实 retry-positive 缺样本；RC2 桌面受控 retry 卡片、主题跟随、合成非空瀑布与动态非空窄窗结果均有独立记录。全量 comparator coverage 与生产真实 retry-positive 仍是候选门槛边界。
- [x] **Step 4: 完成主仓本地提交并确认两个仓库工作树干净。** 主仓和独立插件均本地提交；确认双仓工作树干净。保持本地，不推送、不打 tag、不发布。

### Task 14: 审计 opaque raw 并补齐隔离 GUI 最后窗口退出验收

**Goal:** 仅依据可核对的 DSH schema 解码真实会话中的安全事件；未知、截断和没有安全投影的记录继续阻断 coverage。实际验证独立 app 的最后窗口退出链，保留未满足的发版门槛。

- [x] **Step 1: 对真实 raw 与截断帧做匿名审计。** 新增 `scripts/audit-dsh-opaque-coverage.ts`，只输出聚合类型和计数。101 个会话为 100 full、1 tail；baseline 6,934 raw、1,270 opaque、40 truncated。原始 opaque 共 15 种类型；40 条截断均按前缀、长度和原生 type 找到完整源帧，且属于 `developer/message`。
- [x] **Step 2: 严格投影 DSH compaction summary 模型调用并加入回归。** 仅接受已核对 envelope/data/content block schema 且 `llmStreamCall === true` 的事件，投影只带活动种类、原生 seq 和来源 type，不保存 summary/rawOutput，不填 turn/step。未知字段或坏结构仍是 raw。coverage 解码范围内 36 条转为 activity（33 full + 3 tail），candidate raw 降至 6,898、opaque 1,234、truncated 4；schema 正反例与“不满足 retry step 活动条件”均有测试。独立 retry 源 oracle 全文件验证 57 条（33 full + 24 tail）；其中 tail head 的 21 条超出 coverage 窗口，仍由 tail partial 阻断。
- [x] **Step 3: 复跑跨版本、生产日志和本地包门禁。** 15 个完整会话 comparator comparable=true、warnings=[]、4 个 tool-failure fingerprints 的 24 次观察 unchanged。101 会话全量因 opaque 1,234、truncated 4、tail 1 且 coverage mismatch 保持阻断；变化只用于诊断。DSH retry oracle 检查 266 个可比候选，生产正例 0；retry merge/HTTP 差异 0。`npm test` 278/278、typecheck、build、core tarball smoke、plugin pack 与 `git diff --check` 通过。
- [x] **Step 4: 验收真实可见 NSWindow 的最后窗口关闭。** 临时 regular NSApplication harness 将真实 NSWindow 排到后方但不激活 app，实际关闭后记录 `windowWillClose`、terminate=true、`applicationWillTerminate`，并由 shell 验证临时 sidecar PID 和 health endpoint 退出。8 秒 watchdog 未触发；`build_and_run.sh --build-only` 未启动或替换 `/Applications` 预览，复查原实例仍健康。
- [x] **Step 5: 记录当时观察到的门槛并保留本地状态。** 真实生产 retry-positive 样本仍不存在，opaque raw 与 tail coverage 继续阻断全量结论。独立 app 的 DSH NEXT pointer、XCTest/Xcode、签名与公证限制只属于当时的 app 生命周期工作，不计入 Task 15 核心包 / 插件验收；只提交本地变更，不推送、不发布、不打 tag。

### Task 15: 收敛 DSH coverage 并验收核心 npm 包与独立插件

**Goal:** 以可复现的本地证据完成核心 npm 包与独立 DSH 插件候选验收。仅按 `@deepseek-ai/dsh@0.4.0-rc.2` 明确 schema 投影真实日志事件；未知或结构不符的行继续阻断 coverage。没有生产 retry-positive 时保留具体样本门槛。独立 macOS 客户端分发、签名、公证、自动更新和 XCTest 不属于本任务；不推送、不发布、不打 tag。

- [x] **Step 1: 固化 acceptance-only 全量读取对照。** baseline `e001da8` 与 candidate `40fa318` 对同一批 101 个 DSH 会话执行 full read；两侧都是 full=101 / tail=0，文件集合一致且扫描期间 size/mtime 未变。baseline 57 个 `compaction/summary` raw 与 candidate 57 个严格 projection 一一对应；另 24 个 `developer/message` raw 与 24 个 candidate metadata marker 一一对应。归一化后两侧 raw=9,170、opaque=1,541、truncated=0，只有 `opaque_raw_events_present`；comparator 仍以 `coverage_incomplete` 阻断。
- [x] **Step 2: 对 `developer/message` 与剩余 opaque 类型做匿名 schema 归因。** 按 `@deepseek-ai/dsh@0.4.0-rc.2` 严格投影 tool-registry source、精确增删工具 block、非空 toolName、append、无 sourceEventSeqs 且 `headerSeq` 仅在 addition 存在时合法的 developer message；replace / source refs 因缺少完整 surface 上下文而保留 raw。默认窗口投影 18 条 developer message，full read 共 24 条，并消除 baseline 的 5 条 developer/message truncation。`node scripts/audit-dsh-opaque-coverage.ts --full` 匿名记录 15 类、1,541 条 residual opaque 的字段形状；隐私/状态/重建上下文未被证明安全的类型继续保留 raw。
- [x] **Step 3: 重跑生产与受控 retry oracle。** 生产 DSH 检查 275 个可比候选，expected/product positives 均为 0、mismatch=0；不据此宣称生产收益。全文件源 oracle 统计 57 条 compaction model call；默认 coverage 窗口可见 36 条。`accept-dsh-retries` 的 2,858 组完整配对、1 组仅调度，source/activity/父子合并/HTTP 差异均为 0。loopback-only 受控样本 `requests=2, scheduled=1, started=1, before=0, candidate=1, oracle=1, nonLoopbackNetworkAttempts=0`。
- [x] **Step 4: 重跑核心包和独立插件全部本地发行门禁。** 主仓 `npm test` 281/281、typecheck、build、`npm run verify:pack`（13 MB core tarball）和 `npm run plugin:pack` 均通过。独立 `dsh-agent-blackbox@0.3.0` 同步主仓构建产物并通过测试 9/9、81-file tarball smoke；核心同步 commit `c92c674`、README/changelog commit `4e9afb7`。官方 npm `latest` / `next` 为 DSH `0.4.0-rc.2`；既有隔离 CLI/Web/桌面路由、retry 卡片、主题跟随与窄窗 UI 证据仍适用。双语 README、changelog、spec 和 acceptance 已同步；主仓 diff check 通过。
- [x] **Step 5: 明确最终门槛并保留本地状态。** 包级测试与安装 smoke 已通过，但不能标记全量 coverage 为完整：full read 仍有 1,541 条 opaque raw，需对 15 类事件分别补齐有官方 schema、有上下文约束且有正反例的 adapter 支持后再消除；任何未知/必要事件继续阻断。生产 retry-positive 仍为 0，解锁真实修复收益需至少一条完整生产 DSH 会话满足 matching schedule/start key、无后续同 key assistant activity，且独立 oracle 与产品均命中、mismatch=0。客户端 app 分发不属于核心包/插件门槛；本轮仅本地提交，不推送、不打 tag、不发布。

### Task 16: 安全投影 DSH model selection 并复跑本地候选门禁

**Goal:** 只按 DSH `0.4.0-rc.2` 官方 schema 处理 `model/selection`，减少真实日志 opaque 数量但不把路由选择误认成模型调用；重新执行跨版本、retry、核心包和独立插件验收，记录仍未满足的全量 coverage 与生产正例门槛。只做本地变更和提交，不推送、不发布、不打 tag。

- [x] **Step 1: 审核 schema 与原始样本。** 官方类型将 `model/selection` 定义为下一步路由选择；真实全量审计找到 184 条，字段形状为 `provider/model` 与可选 `reasoningEffort`。只把类型和原生 seq 写入 marker，不保存路由值，也不产 `llm.activity`；unknown field、空值和错类型继续保留 raw。其余 14 类无法仅凭逐行结构安全投影，维持 coverage blocker。
- [x] **Step 2: 加入正反回归并更新验收脚本。** 测试覆盖严格 envelope/data allowlist、字段类型和非空条件、未知键、隐私脱敏、无模型 activity 与不改会话模型元数据。跨版本 full-read 按每个会话原生 seq 一一核对 baseline raw 和 candidate marker；retry oracle 的 15-session cohort 断言基于当前发现的指纹数，不再依赖会随真实会话增长而变化的旧计数。
- [x] **Step 3: 重跑真实 coverage、跨版本与 retry oracle。** 默认读取 101 个会话（100 full / 1 tail）：raw=6,898、opaque=1,102、truncated=0，model selection 投影 114 条。Acceptance-only full read 为 101/101 full、raw=9,170、opaque=1,357、truncated=0，184 条 model selection 与 baseline seq 一一对应；comparator 仍以 `coverage_incomplete` 阻断。生产 retry oracle 检查 283 个可比候选，正例 0/0、差异 0；受控 loopback 样本为 `requests=2, scheduled=1, started=1, before=0, candidate=1, oracle=1, nonLoopbackNetworkAttempts=0`。父子 merge / real HTTP oracle 差异仍为 0。
- [x] **Step 4: 验收核心 npm 包和独立 DSH 插件。** 核心 `npm test` 282/282、typecheck、build、13 MB `verify:pack` 与主仓 `plugin:pack` 通过。独立 `dsh-agent-blackbox@0.3.0` 同步新 core/web，测试 9/9，81-file tarball 安装和 host route/reliability/retry assets smoke 通过；独立插件本地提交为 `6fd1f19`，核心实现提交为 `99431ba`。
- [x] **Step 5: 更新 README 与候选记录，保留当时门槛。** 中英文 README、CHANGELOG、spec、acceptance 与本 plan 已说明脱敏 selection marker 语义及当时的 coverage 边界。后续 schema 审计与严格 marker 投影由 Task 17 继续跟踪；真实生产 retry-positive 仍需至少一条完整真实会话具备 matching schedule/start、后续无同 key assistant activity，且独立 oracle 与产品均命中、mismatch=0。客户端分发不计入本目标。

### Task 17: 审计剩余 DSH opaque 并完成证据支持的安全投影

**Goal:** 对当前仍阻断 coverage 的 raw 类型逐类核对 DSH 官方 schema 与真实上下文，只实现能够证明保留必要语义、且不泄漏敏感 payload 的投影。严格 unknown-event 和不完整源门禁继续 fail closed；生产 retry-positive 独立报告，不由受控 fixture 替代。用户后续明确允许在真实正例尚缺时发布，并将它保留为 issue 到来后补验的已知限制。

- [x] **Step 1: 固定官方 schema 与版本证据。** 2027-01-01（UTC 2026-12-31）复查官方 npm registry：DSH latest/next 为 0.4.0-rc.2，alpha 为 0.4.1-alpha.1，Node engine 为 ^24.22.3 || >=26.13.1；本轮 schema 投影按已验收 RC2 persistence catalog 与嵌套字段约束执行，真实样本形状不外推为未验证版本保证。
- [x] **Step 2: 逐类审计剩余事件的闭合结构与关系上下文。** 对固定 101-session cohort 的默认与 full raw 逐类审计；compaction/prune 242/242 条满足 current-surface span、紧邻 replace 与 sourceEventSeqs 关系；goal/change 200、subagent/descriptor 44、team/task 20 条按闭 schema 审计。
- [x] **Step 3: 只实现有证据支持的 marker。** 四类 marker 仅在稳定完整源上按闭合顶层/嵌套 schema、每 type all-or-none 与原生 seq 唯一映射投影为 type+seq；schema 错形、nested unknown 与关系断裂均保留 opaque。定向正反回归与 payload 隐私检查通过，整仓 npm test 311/311。
- [x] **Step 4: 复跑 coverage、跨版本和 retry 门禁。** DSH 专项 reliability scan 在 worker 中 full-read 101/101、raw 9,170、opaque/truncated/decoder/source-integrity 皆 0；普通 session UI 仍使用 fast-tail。15-session 跨版本 cohort comparable=true/warnings=[]；固定 101-session full-read comparator 两版 comparable=true/warnings=[]，9 fingerprints/430 observations unchanged。生产 retry oracle 1,619 candidates、expected/product positives 0/0、mismatch 0。受控 DSH retry、retry merge、parent/child 与 HTTP oracle 均通过；真实 retry-positive 缺失按用户后续决定作为已知限制随版发布。
- [x] **Step 5: 重跑核心 npm 包与独立插件的本地门禁并更新记录。** 核心 test 312/312、typecheck、build、verify:pack 与 plugin:pack 通过；独立插件 test 10/10、83-file tarball smoke 通过并本地提交 b490952。双语插件 README、CHANGELOG、spec 与 acceptance 同步精确 alpha 兼容范围及剩余 retry 正例门槛。候选本地保留。
- [x] **Step 6: 按后续发布决定记录真实 retry-positive 覆盖边界。** 本轮 1,619 个生产候选中 expected/product positive 均为 0，没有一条完整真实 DSH 会话满足 matching schedule/start key、started 后无同 key assistant activity 且独立 oracle 与产品均命中的条件。隔离 profile 中的 provider 请求没有产生 retry schedule/start；受控 loopback 正例也不代替生产证据。用户后续明确决定先发布并在 issue/合适真实样本出现后补验，因此该缺失随版本作为已知限制，不宣称真实生产正例已通过。
- [x] **Step 7: 复验精确 DSH alpha 兼容范围。** 2027-01-02 使用当前独立插件 `0.4.0` tarball 在 Node `24.22.3` 的隔离 DSH `0.4.1-alpha.2` Web profile 实测：HTTP 200；侧栏入口、`/blackbox/` iframe、执行流、事件、KPI、overview/compare/reliability 路由均可用；页面与控制台错误为 0。独立页面发现 4 个 splitter，左侧 splitter 的键盘调节同步更新 `aria-valuenow`、CSS 变量和布局状态；embed 模式按设计隐藏 splitter。iframe 主题按钮保持“跟随宿主”，宿主动态切换由既有主题回归覆盖。alpha 桌面实例未单独验收；真实生产 retry-positive 缺失按 Step 6 记录为已知限制。

### Task 18: 采用开放 DSH 最低兼容线并分离逐版本证据

**Goal:** 参考 `dsh-mcp-skills-board` 的声明策略，为 DSH 插件声明稳定最低版本而不随每个 prerelease 增补精确范围；README 与验收记录仍逐版本陈列真实证据，不把开放范围描述成未来版本 E2E 保证。只做本地修改与提交，不推送、不发布、不打 tag。

- [x] **Step 1: 核对策略、宿主判定与 registry。** Skills Board 声明 `engines.dsh: >=0.4.0-rc.1`、peer `*`，并将范围与逐版本验收分开。DSH evaluator 优先检查 `engines.dsh`，SemVer 使用 `includePrerelease: true`；2027-01-01 `npm view` 仍显示 `latest` / `next` 为 `0.4.0-rc.2`、`alpha` 为 `0.4.1-alpha.1`。
- [x] **Step 2: 更新核心集成和独立插件清单及回归。** 两份清单均使用 `engines.dsh: >=0.2.0-rc.2`、`peerDependencies: *`；各自测试和打包脚本锁定声明。此策略保留 Blackbox 自己的最低线，不照搬 Skills Board 的较新最低版本。
- [x] **Step 3: 更新双语使用说明和本地验收记录。** 插件 README 明确区分声明范围、桌面 runtime `0.3.0-rc.3`、RC2 与 alpha Web profile 的实际证据，并保留 alpha 桌面未验收和生产 retry-positive 缺失的界限；核心双语 CHANGELOG、插件 CHANGELOG 与 acceptance 同步。
- [x] **Step 4: 复跑核心 npm 包和独立插件门禁。** 核心 `npm test` 312/312、typecheck、build、`verify:pack` 和 `plugin:pack` 通过；独立插件 `npm test` 10/10、83-file `verify:pack` 通过；双仓 `git diff --check` 通过。
- [x] **Step 5: 复核并分别本地提交。** package、测试、双语文档与 acceptance 的范围一致；完成独立本地提交。不推送、不发布、不打 tag。
