# 跨会话可靠性模式实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 从 DSH、Claude Code 和 Codex 本机日志中找到可重复、可回链的失败/未知/重试证据模式。

**Architecture:** 新 `src/reliability.ts` 在单个 source session 范围内适配事件并派生 allowlisted pattern；它复用 `retry-diagnostics.ts`，但不导出会话正文。新增专属 worker-backed API 和可靠性页，避免扫描时阻塞 DSH 宿主与现有回放。

**Tech Stack:** TypeScript、Node worker_threads、Node 原生 test、原生 JavaScript/CSS、Chrome。

**Spec:** `docs/superpowers/specs/2026-12-26-reliability-patterns.md`

## Global Constraints

- Node.js >=22.19；不增加运行时依赖。
- 仅读取本机 DSH、Claude Code、Codex 日志；不联网、不遥测、不修改源文件。
- 不纳入原始错误正文、prompt、message、工具参数或输出；不推断根因或修复成功。
- 大会话 partial / skipped coverage 必须可见；父子 DSH session 不重复合并计数。
- 所有 UI 文案与提交正文为中文；README 中英文同步。
- 仅本地实现、验收、提交；不推送、不创建 PR、不发版。

---

### Task 1: 可靠性模式纯模型（TDD）

**Files:**
- Create: `src/reliability.ts`
- Test: `test/reliability.test.ts`
- Reuse: `src/session-source.ts`, `src/retry-diagnostics.ts`, `src/sources.ts`

**Interfaces:**
- `scanReliability({ roots?, runtime?, limit?, evidenceLimit? }) -> ReliabilityReport`
- `ReliabilityReport = { patterns: ReliabilityPattern[], coverage: ReliabilityCoverage }`
- Pattern evidence 最多 12 条；fingerprint 和排序稳定。Retry 仅用完整关联键配对 scheduled/started，partial tail 的 started-only 不算 incomplete/no-activity；`retry_started_no_activity` 只能是带 observed-through seq 的 provisional 观察。

- [x] **Step 1: 写四类信号和跨会话去重的失败测试。**
  建两个临时 native session：一个含 `tool.result ok:false` 与完整 scheduled→started 且无 activity 的 retry；另一个含同一 tool failure。另用纯 classifier event fixture 覆盖 `ok` 缺失、重复 phase、missing sourceSeq、same-timestamp activity、下一 retry scheduled、父子同 retry key 与 unrelated message。断言跨会话 count、distinct sessions、repeated、phase-level behavior 和 observed-through 边界。
- [x] **Step 2: 验证 RED。**
  运行 `node --test test/reliability.test.ts`；预期模块不存在或 `scanReliability` 不存在，确认失败来自缺功能。
- [x] **Step 3: 写模式识别最小实现。**
  注入 roots 后调用 `discoverAll(roots)`；每个 source 独立用 `decodeSessionWithDiagnostics(session, false, 1)`，tool result 仅读 boolean 与 allowlisted tool 名；retry 经 `createRetryIndex/feedRetryEvent/queryRetries`。以规范化字段生成稳定 fingerprint，并统计 occurrence、session 与最多 12 条 evidence。
- [x] **Step 4: 为保密、覆盖与归属补测试。**
  在 message/output/failure.message/tool args 放入 `SECRET_MARKER`，断言 report JSON 无 marker；另测 partial started-only 不计 retry issue、partial 里 scheduled+started 可见的结构 mismatch、无效文件 skipped、truncated/raw diagnostics 影响 coverage，以及相同 parent/child retry 不被重复并入。
- [x] **Step 5: 跑定向测试与类型检查。**
  运行 `node --test test/reliability.test.ts` 和 `npm run typecheck`；所有信号分类和 coverage 断言通过后再进入 API。

### Task 2: Worker 与 reliability API（TDD）

**Files:**
- Create: `src/reliability-worker.ts`, `src/reliability-async.ts`, `test/reliability-api.test.ts`
- Modify: `src/server.ts`

**Interfaces:**
- `GET /api/reliability?runtime=<dsh|claude-code|codex>&limit=<1..500>&refresh=1`
- Response includes `{ loading, report?, error? }`; first request may be loading, completed report preserves coverage. Snapshot is added by the third plan and is not part of this API stage.

- [x] **Step 1: 写 API 测试。**
  使用隔离 roots 下的两个 synthetic sessions，验证 loading 到完成、runtime filter、bad limit 为 400、`refresh=1` 重算、decoder error 不表现为空列表。
- [x] **Step 2: 验证 RED。**
  运行 `node --test test/reliability-api.test.ts`；预期 `/api/reliability` 返回 404。
- [x] **Step 3: 实现 worker-backed 计算。**
  新 worker 接受带 id 的一次性 reliability 请求；主线程有 120 秒超时和错误响应，正常完成后终止 worker。测试可注入 roots；生产使用 `defaultRoots()`。请求共用短时 memo，refresh 跳过 memo。
- [x] **Step 4: 暴露只读 route 并验证。**
  在 server router 检查 runtime/limit 字面格式；异步 worker 完成后返回 report，异常用 500 + 明确 error。重跑 `node --test test/reliability-api.test.ts test/reliability.test.ts`。

### Task 3: 可靠性页面和 evidence 跳转（TDD + Chrome）

**Files:**
- Create: `web/reliability.html`, `web/reliability.js`
- Modify: `src/server.ts`, `web/overview.html`, `web/overview.js`, `web/app.js`, `test/static-assets.test.ts`
- Test: `test/reliability-view.test.ts`

**Interfaces:** 页面从同源 `/api/reliability` 读取；证据链接跳转至 `/?file=<allowed source>&seq=<event seq>`。新增 `GET /api/events?seq=<non-negative safe integer>` 精确读取单条 event，供 `web/app.js` 处理初始定位；不能用 timestamp 定位代替 seq，因为同时间戳可有多条事件。不把 evidence 写进 localStorage。

- [x] **Step 1: 先写纯 view model 测试。**
  覆盖 repeated-first 排序、runtime/kind filter、empty/loading/partial/skipped 提示、HTML escaping 和 evidence link 精确 seq。
- [x] **Step 2: 验证 RED。**
  运行 `node --test test/reliability-view.test.ts test/static-assets.test.ts`；预期可靠性资源缺失。
- [x] **Step 3: 实现页面和过滤交互。**
  增加 Overview 导航入口；展示 fingerprint 维度和 count，展开最多 12 条本机 evidence；在 server 中增加严格校验的 `/api/events?seq=` 精确单事件响应，在 `web/app.js` 中消费首页 URL seq 并定位/选中该事件；显示 coverage 边界，永不显示原始 failure message。
- [x] **Step 4: 跑定向测试并在 Chrome 走查。**
  Chrome 检查真实扫描结果、覆盖提示和刷新时旧报告保留；视图/API/静态资源测试覆盖 repeated、single occurrence、empty、partial、失败重试、窄屏 CSS 契约、精确 seq 深链和同 timestamp 区分。浏览器 console 不作为 clean 门槛，因为当前 CUA surface 不暴露 DevTools。

### Task 4: 真实 DSH 模式 oracle 与交付

**Files:** 新增 `docs/acceptance/evidence-regression/acceptance.md`；按需新增脱敏 aggregate JSON。

- [x] **Step 1: 用独立只读脚本对真实 session 结果抽样核对。**
  分别按 raw source records 计算 DSH tool outcomes 与 retry 状态，再与 reliability report 的 kind、source seq、session ownership 比较；记录 aggregate counts 和差异数，不输出路径或正文。
- [x] **Step 2: 修复每个发现并重跑对应 RED/GREEN 回归。**
  每个 mismatch 必须先追加 synthetic regression test，再修实现；oracle 差异归零后再继续。
- [x] **Step 3: 更新 spec/plans 和验收记录。**
  记录真实 coverage、Chrome 状态、限制与错误类别；不把 activity_observed 当成功。
- [x] **Step 4: 跑 `npm test`、`npm run typecheck`、`npm run build`、`npm run verify:pack`、`npm run plugin:pack`、`git diff --check`。**
  所有命令退出 0 后审阅整批 diff 并本地提交。
