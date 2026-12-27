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
- [x] **Step 3: 实测全量日志并验证 coverage 门禁。** 99 会话全量 diagnostic comparison 显示 9 个 tool-failure fingerprints、361 次观察均 unchanged；因 opaque raw 1,266、truncated 40、tail 1，comparison 必须不可比。pattern diff 只作诊断，不宣称修复效果。
- [x] **Step 4: 核对目标模式的真实数据边界。** 真实 oracle 检查 201 个可比候选，预期正例 0、产品正例 0、差异 0；15 会话完整 cohort 与全量日志均无目标模式。固定 scheduled→started→allowlisted internal raw→EOF fixture 的独立预期为 1，`e001da8` 修复前为 0、`986bf39` 修复后为 1。真实日志没有触发该修复，fixture 结果不代表真实收益。
- [x] **Step 5: 更新文档并完成门禁。** 已同步 spec、README 中英文、CHANGELOG 中英文和 acceptance；跨版本脚本、263/263 测试、typecheck、build、核心包安装/API 冒烟、DSH 插件打包和 `git diff --check` 均通过，随后只做本地提交，不推送或发版。

### Task 7: 明确无真实正例时的候选验收门槛

- [x] **Step 1: 盘点安全复现路径。** 现有 DSH 会话保持只读。确认可用独立临时 DSH runtime、仅 loopback 受控 provider 产生由 DSH 实际写出的 retry 日志；不调用外部 provider、不读 provider 凭据、不改用户 profile。
- [x] **Step 2: 让生产日志 oracle 分开报告 checked / expected positive / product positive。** 重跑 99 个会话后分别记录 201 / 0 / 0，mismatch=0；全量 incomplete coverage 仍阻断。此项仅描述既有生产日志覆盖。
- [x] **Step 3: 验证隔离 DSH-runtime 样本的修复前后版本。** 更新超时取消、worktree 保留清理与 fail-closed 网络 guard 后重跑通过：同一份 DSH 原生日志在 `e001da8` 修复前为 0、candidate 为 1、独立 oracle 为 1；2 次 loopback 请求，被拦截的非 loopback 网络操作为 0。临时目录与基线 worktree 已清理。此受控结果与生产日志 oracle 分开报告。
- [x] **Step 4: 在不打断用户会话的条件下验收当前 DSH UI。** DSH NEXT 中可靠性路由已实际打开并完成扫描；覆盖范围可见，工具失败 evidence 可跳回真实 DSH `.zstd` 会话和对应事件序号。另有真实 retry 会话无法从 Blackbox 会话切换器选入，因此 retry 正例卡片仍未验收，详见 acceptance。
- [x] **Step 5: 同步候选门槛文档、运行完整检查并本地提交。** README、spec、plan、acceptance 和 changelog 已同步；受控 DSH-runtime 修复前后与独立 oracle、生产日志 oracle、固定 cohort 跨版本 oracle、插件 UI 路由测试、264 项测试、typecheck、build、核心包安装/API 冒烟、插件打包和 `git diff --check` 均通过。Chrome 已验收候选可靠性 UI 与窄屏。DSH NEXT 现场已打开可靠性页并验证扫描、coverage 和原事件跳转；retry 正例卡片、宿主内主题切换与窄窗口仍未验收，详见 Task 8 与 acceptance。本地候选不创建 tag、不推送、不发布。

### Task 8: DSH 插件路由与 live UI 验收

- [x] **Step 1: 在插件宿主测试中覆盖可靠性 HTML、完整脚本依赖、API 与 prefix-stripped URL。** 自动化均通过；这证明当前源码 handler 能正确挂载，不替代运行中 DSH 的宿主集成验收。
- [ ] **Step 2: 完成 DSH 宿主内的 retry 正例、主题和窄窗口验收。** reliability 页面、扫描 coverage 和原事件跳转已在 DSH NEXT 现场验证；当前会话的 retry 空态符合预期，但本机含真实 retry 调度的会话无法从 Blackbox 会话切换器选入。宿主内主题切换和窄窗口布局也未实测。处理会话选择路径后，再验收 retry 卡片；不把 Chrome 自动化结果当作宿主内主题/尺寸验收。
