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
