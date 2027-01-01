# DSH 可解释重试与恢复诊断 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在现有本地回放器中提供带原生序号证据的 DSH 重试诊断，并完成真实会话验收。

**Architecture:** DSH 适配器输出 retry/activity 规范事件；纯派生模块收集证据，projector 全量/增量共用。窄 API 暴露当前时刻的诊断；现有检查器提供列表、详情和定位。

**Tech Stack:** TypeScript、Node.js 原生测试与 HTTP、原生浏览器 JavaScript/CSS、zstd 日志。

**Spec:** `docs/superpowers/specs/2026-12-08-dsh-retry-diagnostics.md`

## Global Constraints

- Node.js >=22.19；不增加运行时依赖。
- 核心 npm 名为 agent-blackbox-core；独立插件为 dsh-agent-blackbox；本批不改版本、不推送、不发版。
- 原生日志只读；不保存会话正文、工具参数、原始路径或凭据到验收产物；验收只存聚合计数与合成 fixture 截图。
- 新事件须保留到 DSH 子会话合并；事件/首屏缓存版本一起失效，避免旧缓存吞事件。
- 现有工具结果、失败导航、统计、主题、实时索引和其他 runtime 不退化。

---

### Task 1: 规范事件与派生诊断（核心实现者）

**Files:** 修改 `src/schema.ts`、`src/adapters/dsh.ts`、`src/projector.ts`、`src/session-source.ts`、`src/event-cache.ts`、`src/snapshot-cache.ts`；新增 `src/retry-diagnostics.ts`、`test/retry-diagnostics.test.ts`、`test/dsh-retry.test.ts`。

**Interfaces:** 输出 spec 定义的 `createRetryIndex()`、`feedRetryEvent(index,event)`、`queryRetries(index,{at?,limit?,session?})` 与 `ix.agg.retries`。API 只消费 queryRetries，不扫描原始事件。

- [x] 写合成 DSH 日志与手工期望：seq 10 retry、11 started、12 message → 一条 activity_observed；另一 session 相同 ID 不配对；缺 retryId → incomplete；started-only → incomplete；重复 scheduled → incomplete；下一次 retry 前没有 activity → started。回放 at 在启动前仅显示 scheduled。
- [x] 运行 `node --test test/dsh-retry.test.ts test/retry-diagnostics.test.ts`，记录旧实现失败原因（缺规范事件/缺诊断）。
- [x] 按 spec 定义新增类型和映射、纯诊断索引、projector feed 与缓存失效；禁止基于文字相似性猜关联。
- [x] 同一测试中用 `buildIndex(events)` 与分段 `extendIndex(buildIndex(first),rest)` 调用 queryRetries，分别对照手工状态/源序号和彼此结果。
- [x] 重跑定向测试及 `npm run typecheck`。自审 diff，提交本地逻辑变更并记录红绿证据。

### Task 2: 重试检查器（界面实现者）

**Files:** 修改 `web/app.js`、`web/index.html`、`web/style.css`；按职责需要新增 `web/retry-view.js` 与类型声明、`test/retry-view.test.ts`；若新增静态资源，修改 `src/server.ts` 的静态白名单仅该部分。

**Interfaces:** 消费 `GET api/retries?at&limit&file&full`；response 和 record 完全遵从 spec。复用现有 seek、drawer、搜索、主题、列表键盘操作。

- [x] 先为重试展示/模型转换写行为测试：未知/attempt/message 阶段、HTML 注入安全、缺失字段显示未知、空态和范围提示；执行 `node --test test/retry-view.test.ts` 看预期失败。
- [x] 添加重试页签，按记录展示阶段与摘要；详情列出 failure、各 Evidence 的 API seq 和源 seq，并提供分别跳转按钮。
- [x] at 使用当前回放时间，请求遵守会话切换/序号竞争保护；跟随追加刷新；切换会话清空上次结果；错误不能表现为空态。
- [x] 运行定向测试，浏览器联调留给 Task 4；自审并提交本地逻辑变更。

### Task 3: API 和契约回归（主 agent）

**Files:** 修改 `src/server.ts` API 部分；新增 `test/retry-api.test.ts`；README 中英文和验收记录。

**Interfaces:** 读取 `ix.agg.retries`，调用 `queryRetries`；响应增加 coverage/loading/notice。

- [x] 写真实 HTTP 测试：合成 NDJSON 三阶段请求 at=调度时间只见 scheduled；完整请求见 activity；非法 at/limit → 400；另一个 file 返回独立记录；上限不截断配对证据。
- [x] 运行 `node --test test/retry-api.test.ts` 确认路由缺失导致断言失败。
- [x] 路由验证 Number.isFinite 与 limit 1..500 整数，加载中等待 source.whenReady，复用现有 full/file 解析；返回稳定范围说明。
- [x] 重跑 API/核心/界面定向测试，再运行 `npm test`、`npm run typecheck`、`npm run build`；修复真实缺陷并补回归。

### Task 4: 真实会话验收、独立审查和交付（主 agent + 审查者）

**Files:** 新增 `scripts/accept-dsh-retries.ts`、`docs/acceptance/dsh-retry-diagnostics/acceptance.md` 与脱敏聚合 JSON；更新此计划勾选状态。

- [x] 独立原生解析器按 session/retryId/turn/step/retry 核对每个调度和启动的源 seq，与适配器/派生结果逐条对照；只输出计数、失败类别与匿名编号，不输出正文或路径。
- [x] 运行 `node scripts/accept-dsh-retries.ts` 扫描本机 DSH；真实单会话通过产品 HTTP 路由核对；任何错误确定关联必须复现、补失败测试、修复后复验。
- [x] 合成 fixture 启动本地 UI，用 Chrome 验证重试页签、搜索、详情三阶段跳转、回放、主题、窄屏、无证据/尾部提示；截图只含合成内容。
- [x] 准备独立审查 diff，审查者分别给出 spec compliance 和 code quality 结论；无阻断问题，补足父子 session 归属校验和 `/api/retries` tail coverage 回归。
- [x] 最后代码变化后运行 `npm test`（205/205）、`npm run typecheck`、`npm run build`、`npm run plugin:pack`（623 KB）；四项均退出 0，`git diff --check` 通过。
- [x] 创建本地提交并确认工作树干净；验证完整后更新持续目标状态。核心验收提交为 `ecc7aeb`；本次 UI/UX 迭代已通过完整回归并纳入本地提交，本批未向远端推送或发布。

## 执行记录

2026-12-08：用户已授权持续本地实现和真实验收；直接按上述任务分工推进。工作分支 `feat/dsh-retry-diagnostics`，基线 `564ed73`。会话日志只读。运行过程发现的问题与证据统一记录至 acceptance.md。

2026-12-26：最终复验扩展了原生 source seq 唯一性检查、逐条父子 session 归属检查和真实会话 HTTP 对照；99 个会话的 oracle、适配器、索引及真实 HTTP 结果差异为 0。补充 `/api/retries` tail coverage 回归，API 失败状态夹具改为路由边界注入，时间参数允许标准小数与指数格式。独立 spec compliance 与 code quality 审查无阻断问题；最终门禁结果记录于 acceptance.md。

### UI/UX 迭代

- [x] 根据真实 DSH 操作走查修正重试卡片标题、上下文字段名、序号用语、搜索范围和原始事件按钮文案；补纯视图回归，并按用户截图修复 KPI 面板窄屏宽度适配。
- [x] 运行重试视图测试和完整回归；本地插件重载后确认 DSH 恢复并显示最新面板；更新 acceptance.md，完成独立审查并本地提交。

2026-12-26：真实 DSH 走查确认当前 54 条记录的首屏标题以 UUID 为主，详情上下文没有字段标签，“打开证据详情”实际展示原始事件 JSON；代码确认搜索仅覆盖 retryId/provider/failure。按 spec 新增可扫读主标题、带标签上下文、明确双序号、按次数/状态/上下文搜索及“查看原始事件”文案。

2026-12-26：按用户截图走查 KPI 区，修复 <=760px 横向滚动卡片导致第二列裁切，并将桌面 rail 改成 clamp 宽度；Chrome 覆盖 1920 至 390px 视口且无卡片越界。DSH 强制重载后出现空白宿主，通过应用内“退出并重启”恢复，重新打开当前 worktree 的开发链接并显示最新本地面板。
