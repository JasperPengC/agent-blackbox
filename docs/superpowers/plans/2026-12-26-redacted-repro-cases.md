# 脱敏可复现用例实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 从单条 reliability evidence 生成内容最小、稳定、可重复验证的本地 case bundle。

**Architecture:** `src/case-bundle.ts` 是无文件系统的纯转换层，只允许显式 event/data 字段；CLI 与本地 API 共用它。CLI 写入采用 exclusive create + 0600 + atomic rename；Web 端通过用户触发的单文件下载保存。

**Tech Stack:** TypeScript、Node crypto/fs、Node 原生 test、原生浏览器 Blob download。

**Spec:** `docs/superpowers/specs/2026-12-26-redacted-repro-cases.md`

## Global Constraints

- 不复制 raw source row、正文、prompt、think、输出、工具参数、错误 message、绝对时间、来源 ID 或原始路径。
- 只保留 schema 明确列出的结构值，并给出 case-local seq/time 和 synthetic IDs。
- case 是离线 fixture 分类回归，不模拟/启动模型或声称复现模型行为。
- 文件采用 exclusive create、0600 权限；不联网，不覆盖既有目标。
- 中文交互与提交正文；仅本地开发和提交，不推送、不发版。

---

### Task 1: Case bundle 转换器（TDD）

**Files:**
- Create: `src/case-bundle.ts`
- Test: `test/case-bundle.test.ts`
- Reuse: `src/retry-diagnostics.ts`, `src/schema.ts`

**Interfaces:**
- `createCaseBundle(events: readonly Event[], selectedSeq: number): CaseBundle`
- `parseCaseBundle(value: unknown): CaseBundle`
- `verifyCaseBundle(bundle: CaseBundle): CaseVerification`

- [x] **Step 1: 写 tool-result 与 DSH retry sanitizer 测试。**
  构造 failure/unknown result 和三阶段 retry。断言 bundle 只保留 allowlist、生成 contiguous case seq/relative t/static IDs，重算 assertion 与 source pattern 相同。verify 必须把非零 assertion 精确绑定到唯一 kind/fingerprint/count；零次 `retry_started_no_activity` 只在唯一完整 retry 的 activity 已观测到时通过。
- [x] **Step 2: 验证 RED。**
  运行 `node --test test/case-bundle.test.ts`；预期 `case-bundle.ts` 模块缺失。
- [x] **Step 3: 实现最小选择和 sanitizer。**
  由 selectedSeq 找唯一 tool result，或从 retry index 找其三阶段证据；复制到新结构时只枚举允许字段，不 spread 输入对象。规范化 JSON 后对 SHA-256 计算 caseId。
- [x] **Step 4: 写 secret-marker 与 bounds 测试。**
  把 marker 放在每种排除字段中，检查 stringify(bundle)、错误和 limitation 均无 marker；断言 `redactions.categories` 只含固定类别与数量；验证 parser 拒绝 64 event/256 KiB 以上输入，及未知 kind、缺少 retry evidence 和非法 schema。导出范围固定为单一 tool result 或 retry group，不应为了触发上限拼接无关事件。
- [x] **Step 5: 重跑定向用例。**
  运行 `node --test test/case-bundle.test.ts`；再次导出 bundle 必须逐字节相同。

### Task 2: CLI capture / verify 与安全文件写入（TDD）

**Files:**
- Modify: `src/cli.ts`
- Create: `test/case-cli.test.ts`

- [x] **Step 1: 写 CLI subprocess tests。**
  验证 `case capture --file <fixture> --seq <n> --out <path>` 写出可 verify bundle；已存在目标、未知 source file、非法 seq、超限 case 各自失败且不修改已有文件。
- [x] **Step 2: 验证 RED。**
  运行 `node --test test/case-cli.test.ts`；预期未知命令/帮助输出没有 case 子命令。
- [x] **Step 3: 实现 CLI 入口。**
  用 `discoverAll()` 对 native input 精确匹配 file，再 `decodeSessionWithDiagnostics`；NDJSON normalized input 用 `loadNdjson`。`case verify` 只解析 bundle 并运行 classifier，不执行其中任何内容。
- [x] **Step 4: 实现安全输出。**
  目标目录不存在时用 `mkdir(..., { recursive:true, mode:0o700 })`；以 wx 标志写临时文件 mode 0600，再 rename 到新目标，发现目标已存在即失败并清临时文件。
- [x] **Step 5: 验证帮助、权限和错误码。**
  重跑 `node --test test/case-cli.test.ts test/case-bundle.test.ts`；断言 verify mismatch/invalid JSON 为非零退出，bundle 权限 0600。

### Task 3: Pattern evidence 下载 case

**Files:**
- Modify: `src/server.ts`, `web/reliability.html`, `web/reliability.js`
- Test: `test/reliability-api.test.ts`, `test/reliability-view.test.ts`

- [x] **Step 1: 写 API / view 测试。**
  已知 source file + seq 返回 sanitizer bundle；非 discoverAll file 返回 403；UI 的“下载脱敏用例”触发下载且文件名只由稳定 caseId 组成。
- [x] **Step 2: 验证 RED。**
  运行对应两个测试文件，确认 case route 和按钮缺失时断言失败。
- [x] **Step 3: 实现 route 和下载。**
  route 只读 allowedFile，decode 同一文件后调用 `createCaseBundle`，返回 JSON + attachment header。浏览器对用户触发的请求创建 Blob URL，下载完成后 revoke。
- [x] **Step 4: 验收本机脱敏。**
  DSH fixture 含 prompt、错误正文、路径和工具参数 secret marker；下载 case 后在页面之外用 `rg` 扫 bundle，不得命中任何 marker。

### Task 4: 本地 DSH case 走通并记录

- [x] **Step 1: 在本机只读 DSH session 中选择 retry evidence 并生成本地 case。**
  记录匿名 caseId、source kind、限制枚举和 verify 退出码；不把真实 session path/source seq 写进 acceptance。
- [x] **Step 2: 将 case 复制到新临时目录后运行 `blackbox case verify`。**
  断言输出 pattern 和 count 与 manifest assertion 一致。
- [x] **Step 3: 跑完整测试、typecheck、build、verify:pack、plugin:pack、diff-check。**
  更新验收记录和两个 README，审阅 redaction diff 后本地提交。
