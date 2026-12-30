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
- [x] **Step 3: 实测全量日志并验证 coverage 门禁。** 100 个会话（99 full、1 tail）的全量 diagnostic comparison 显示 9 个 tool-failure fingerprints、361 次观察均 unchanged；因 opaque raw 1,267、truncated 40、tail 1，comparison 必须不可比。pattern diff 只作诊断，不宣称修复效果。
- [x] **Step 4: 核对目标模式的真实数据边界。** 真实 oracle 检查 201 个可比候选，预期正例 0、产品正例 0、差异 0；15 会话完整 cohort 与全量日志均无目标模式。固定 scheduled→started→allowlisted internal raw→EOF fixture 的独立预期为 1，`e001da8` 修复前为 0、`986bf39` 修复后为 1。真实日志没有触发该修复，fixture 结果不代表真实收益。
- [x] **Step 5: 更新文档并完成门禁。** 已同步 spec、README 中英文、CHANGELOG 中英文和 acceptance；跨版本脚本、270/270 测试、typecheck、build、核心包安装/API 冒烟、DSH 插件打包和 `git diff --check` 均通过，随后只做本地提交，不推送或发版。

### Task 7: 明确无真实正例时的候选验收门槛

- [x] **Step 1: 盘点安全复现路径。** 现有 DSH 会话保持只读。确认可用独立临时 DSH runtime、仅 loopback 受控 provider 产生由 DSH 实际写出的 retry 日志；不调用外部 provider、不读 provider 凭据、不改用户 profile。
- [x] **Step 2: 让生产日志 oracle 分开报告 checked / expected positive / product positive。** 重跑 100 个会话（99 full、1 tail）后分别记录 201 / 0 / 0，mismatch=0；raw 6,919、opaque 1,267、truncated 40，全量 incomplete coverage 仍阻断。此项仅描述既有生产日志覆盖。
- [x] **Step 3: 验证隔离 DSH-runtime 样本的修复前后版本。** 更新超时取消、worktree 保留清理与 fail-closed 网络 guard 后重跑通过：同一份 DSH 原生日志在 `e001da8` 修复前为 0、candidate 为 1、独立 oracle 为 1；2 次 loopback 请求，被拦截的非 loopback 网络操作为 0。临时目录与基线 worktree 已清理。此受控结果与生产日志 oracle 分开报告。
- [x] **Step 4: 在不打断用户会话的条件下验收当前 DSH UI。** DSH NEXT 中可靠性路由已实际打开并完成扫描；覆盖范围可见，工具失败 evidence 可跳回真实 DSH `.zstd` 会话和对应事件序号。另有真实 retry 会话无法从 Blackbox 会话切换器选入，因此 retry 正例卡片仍未验收，详见 acceptance。
- [x] **Step 5: 同步候选门槛文档、运行完整检查并本地提交。** README、spec、plan、acceptance 和 changelog 已同步；受控 DSH-runtime 修复前后与独立 oracle、生产日志 oracle、固定 cohort 跨版本 oracle、插件 UI 路由测试、270 项测试、typecheck、build、核心包安装/API 冒烟、插件打包和 `git diff --check` 均通过。Chrome 已验收候选可靠性 UI 与窄屏。当前 worktree 插件已加载到 DSH NEXT，AX/截图确认主要回放区可见；当前样本 retry 为空态符合预期，真实 retry 正例卡片、宿主内主题切换与桌面窄窗口仍未验收，详见 Task 8 与 acceptance。本地候选不创建 tag、不推送、不发布。

### Task 8: DSH 插件路由与 live UI 验收

- [x] **Step 1: 在插件宿主测试中覆盖可靠性 HTML、完整脚本依赖、API 与 prefix-stripped URL。** 自动化均通过；这证明当前源码 handler 能正确挂载，不替代运行中 DSH 的宿主集成验收。
- [ ] **Step 2: 完成 DSH 宿主内的 retry 正例、主题和窄窗口验收。** reliability 页面、扫描 coverage 和原事件跳转已在 DSH NEXT `2.0.29-next` / runtime `0.3.0-rc.3` 现场验证；当前 worktree 插件已加载，AX/截图确认会话时长与指标、工具耗时瀑布、分析区和时间轴可见。当前样本的 retry 空态符合预期，真实 retry 正例卡片仍未验收。切换器全局 300 条上限已改为分页，306 个 DSH-only fixture 证明旧会话可出现在第二页。本地候选 Chromium 在 1280×720、390×844、390×600 与 390×480 下完成布局验收；DSH `0.4.0-rc.1` Web profile 在 1280×900 和 390×844 验证父页面 `color-scheme` 明暗变更与已显示 tooltip 双向更新。最新 DSH `0.4.0-rc.2` Web profile 已加载当前 tarball，1280×720 fixture 实际可见会话指标、工具瀑布、分析、对比入口与时间轴；独立 DSH 空会话在 390×844 与 390×480 确认窄屏结构和时间轴可见，但不含工具数据。最新 rc2 尚未覆盖宿主主题或 Electron 桌面。Task 8 保持未完成。

### Task 9: 核对并验证最新 DSH runtime 兼容性

- [x] **Step 1: 直接核对 npm registry tags 与 engine。** 2026-12-29 官方 registry `latest` / `next` 均为 `@deepseek-ai/dsh@0.4.0-rc.2`；Node engine 为 `^24.22.3 || >=26.13.1`。
- [x] **Step 2: 收紧插件支持范围并同步文档。** package manifest 与中英文 README 对齐为原 `0.2.x` 范围、现场宿主验证的 `0.3.0-rc.3` 和最新 `0.4.0-rc.2`；不再把未经逐版本验证的 prerelease 全线写成已支持。
- [x] **Step 3: 用最新官方 DSH CLI/Web profile 做隔离插件 E2E。** Node `24.22.3` 下通过官方插件管理器安装 packed tarball；未认证路由 401、token exchange 303，认证后的首页和 Blackbox route 均 200。隔离 Web profile 在 Chromium 中实际渲染打包插件的 dashboard fixture，1280×720 下会话指标、工具瀑布、分析区、对比入口和时间轴可见；另用 DSH 自带空会话检查 390×844 与 390×480 窄屏结构及时间轴。该空会话没有工具调用数据；rc2 宿主主题变化与 Electron 桌面仍未验收。
- [x] **Step 4: 修复受控 retry 验收的 DNS Resolver 网络保护。** 对 `node:dns` 与 `node:dns/promises` Resolver 原型上的查询方法一并安装阻断器；2026-12-28 重跑完整受控 runtime acceptance 通过：`requests=2, scheduled=1, started=1, before=0, candidate=1, oracle=1, nonLoopbackNetworkAttempts=0`。临时目录与 baseline worktree 已清理。
- [x] **Step 5: 修复已显示主题提示的同步并加回归。** DSH 改变主题时已显示的 tooltip 立即更新；主题与 tooltip 定向测试通过。当前 worktree 插件已加载到桌面 DSH，但 Electron 宿主主题切换仍未实测。
- [x] **Step 6: 运行最终全门禁、复核 diff 并本地提交。** `npm test` 270/270、typecheck、build、`verify:pack`、`plugin:pack` 与受控 retry oracle 均通过：`requests=2, scheduled=1, started=1, before=0, candidate=1, oracle=1, nonLoopbackNetworkAttempts=0`。文档 diff 已复核并随本地提交完成；独立插件仓库的发布产物不属于本仓库的 `plugin:pack` 验收。保持本地，不推送、不打 tag、不发布。
- [x] **Step 7: 刷新最新 DSH rc2 候选证据并同步本地文档。** 2026-12-29 registry 核对发现 `latest` / `next` 从 rc1 前进到 `0.4.0-rc.2`；更新插件 peer range、回归断言、中英文说明，并在 Node `24.22.3` 下重新安装插件 tarball，验收认证路由、1280×720 fixture 与 390×844 / 390×480 空会话布局。修正预期值后全套 270 测试、typecheck、build、核心包 smoke、插件包构建和受控 retry oracle 均通过；本次文档与 manifest 更新单独本地提交，保持不推送、不发布。

### Task 10: 修复主回放 UI 信息区缺失与窄屏可用性

- [x] **Step 1: 复现瀑布未显示及中央空白。** 真实桌面页面有工具调用但 `.wf-pane` 仍隐藏；追踪到 `refreshStatic()` 更新 spans 后未调用 `applyDensity()`，快照索引补齐与后续 live 更新都可能保留初始空态。
- [x] **Step 2: 修复状态刷新和窄屏区域入口。** 刷新后重新计算密度并安排执行流、最近事件和瀑布渲染；窄屏保留对比入口，为曲线、阻塞归因和会话构成提供展开分析入口；增加时间轴空间并平衡窄屏执行流/瀑布高度，矮屏展开分析改为覆盖层以免挤压瀑布。
- [x] **Step 3: 建立状态边界回归并实测 Chromium。** 3 个实际函数 VM 回归覆盖空→有、有→空和 agent 数变化；先红后绿。1280×720、390×844、390×600 与 390×480 浏览器验收均无横向溢出；390×844 瀑布列表约 165px，分析展开后约 73px，时间轴 73px。390×480 的分析覆盖层不压缩回放区，关闭时瀑布约 59px、时间轴 57px。
- [x] **Step 4: 修正实时投影测试 VM 对新依赖的 mock，重跑完整门禁。** 先前 6 项测试失败是 VM 未 mock 新增的 `applyDensity()`，异常被 `liveTick()` 捕获；补 mock 后 dashboard density + live-projection 定向测试 9/9 通过，完整 `npm test` 270/270、typecheck、build 通过。
- [x] **Step 5: 将当前 worktree 插件实际挂入桌面 DSH，验收真实回放与窄屏 Chromium 布局，并完成门禁。** DSH 桌面现场确认会话时长与指标、工具耗时瀑布、分析区和时间轴可见；Chromium 覆盖 1280×720、390×844、390×600 与 390×480，无横向溢出且矮屏分析覆盖层不压缩回放区。桌面 DSH 窄窗口、宿主主题切换与真实 retry 正例仍未验收，分别记录为边界；Web/Chromium 结果不替代 Electron 宿主验收。完整测试、构建、打包与受控 retry oracle 均通过；只做本地提交，不推送、打 tag 或发布。
