# agent-blackbox v0.2.0 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 完成统计可信度、解析诊断、失败导航及本地验收，交付 v0.2.0。

**Architecture:** 在现有事件、投影和数据源边界补充可信状态与诊断。失败导航复用索引和详情面板，缓存随语义演进失效；不增加运行时依赖。

**Tech Stack:** TypeScript、Node.js 内置模块、原生 JavaScript、node:test。

**Spec:** docs/superpowers/specs/2026-12-04-v02-reliability.md

## Global Constraints

- Node.js >=22.19，零运行时依赖；源码与 dist 两种运行方式均可用。
- 只读原始会话，全程本地处理；使用合成或脱敏样例测试与截图。
- 事件 envelope 维持 v1；新字段采用兼容的可选扩展，历史 ok:true/false 保持语义。
- 没有明确结果的调用或返回不可宣称成功；成功率只计算明确成功与失败的返回。
- 缺失价格不等于零成本；任一侧未定价时不计算成本差额和百分比。
- 回放 seek 与前缀 fold 一致；实时追加、磁盘缓存和首屏快照必须保持同一统计语义。
- 错误定位按事件 seq，不能因同一时间戳的多个事件漏掉失败。
- 中文交互与提交正文；README、CHANGELOG 同步中英文；分支 feat/v0.2.0-reliability。
- 仅本地提交和验收；未经用户另外授权不推送、创建 PR、发布或触发远端工作流。
- 不设置自动化或定时任务；本会话持续执行到本版验收完成。

---

### Task 1: 修正工具结果和成本统计

**Files:**
- 修改 src/adapters/codex-session.ts、src/schema.ts、src/projector.ts、src/sources.ts、src/overview.ts、src/compare.ts、src/report.ts。
- 修改 src/event-cache.ts 及必要的 src/snapshot-cache.ts 版本；修改 web/app.js、web/overview.js、web/compare.js 中受影响的展示。
- 按需要创建 src/adapters/tool-result.ts 或 web/tool-outcome.js，保持函数单一职责。
- 测试 test/session-adapters.test.ts、test/projector.test.ts、test/sources.test.ts、test/compare.test.ts；新增聚焦工具结果与展示口径的测试可用。

**Interfaces:**
- 消费 Event.data 的可选 ok 字段；ok:true/false/缺失分别代表成功/失败/未知。
- Stats、SessionSummary、ToolStat/ToolAgg 增加 successes/unknowns 对应计数（核心 Stats/SessionSummary 用 toolSuccesses、toolUnknowns）；等待返回不能计入 successes。
- CompareResult.deltas.cost 允许 null；web/compare.js 对 null 渲染未知；其他 MetricDelta 不改方向和分母。
- SpanRec.ok 允许未知，工具瀑布能区分未知、等待、明确成功与失败。

- [x] **Step 1: 写回归测试并观察预期失败。**

```ts
test('Codex 非零退出码不算成功', () => {
  const drafts: Draft[] = []
  const inst = codexSessionAdapter.create({ session: 's', agent: 'a', runtime: 'codex' }, d => drafts.push(d))
  inst.onLine(JSON.stringify({ timestamp: '2026-12-04T00:00:00Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c', output: 'Process exited with code 1\nFinal output:\nfailed' } }))
  assert.equal(drafts.find(d => d.kind === 'tool.result')?.data?.['ok'], false)
})
test('未知价格不能生成成本差额', () => {
  const r = computeCompare({ left: fileOf('01a15aaa'), right: fileOf('8f2c41aa') })
  assert.equal(r.deltas.cost, null)
})
```

运行 `node --test test/session-adapters.test.ts test/compare.test.ts`；预期 false 与 true 不一致、null 与数字差额不一致。添加明确成功、未知、正文含退出码但非结果头、未返回调用和已定价零成本的手工期望用例。

- [x] **Step 2: 在适配器边界保留未知，贯通统计与展示。**

```ts
// 返回分类只认布尔值；未知不会落入成功分支。
if (data['ok'] === true) stats.toolSuccesses++
else if (data['ok'] === false) stats.toolFails++
else stats.toolUnknowns++
// 缺价与真实零值分开。
const costDelta = left.cost === undefined || right.cost === undefined ? null : delta(left.cost, right.cost)
```

根据实际 Codex 结构化标识和标准结果头实现退出码提取，正文保持原样。更新 reducer、聚合器、总览缓存、CLI 和回放显示；更新相关缓存版本，避免旧统计复用。unknown 不能用 falsy 判断成失败。所有修改保持已有配对和时长计算。

- [x] **Step 3: 聚焦验证、完整回归、提交。**

运行聚焦测试和 `npm run typecheck`；修正后运行一次 `npm test`。在任务报告记录红/绿命令、退出码与结果；本地提交 `fix(stats): 区分未知工具结果与未定价成本`。

### Task 2: 贯通日志解析与读取范围诊断

**Files:**
- 修改 src/ndjson.ts、src/adapters/types.ts、src/session-source.ts、src/server.ts。
- 必要时修改 src/session-worker.ts、src/session-worker-client.ts、src/event-cache.ts、src/snapshot-cache.ts 传递/缓存诊断。
- 修改 web/app.js、web/index.html、web/style.css，增加小型诊断区；必要时创建 src/diagnostics.ts。
- 测试 test/ndjson.test.ts、test/live-reload.test.ts；新增 test/diagnostics.test.ts，覆盖实际数据源和 HTTP API。

**Interfaces:**
- ParseResult.skipped 仅计算丢弃行；新增 salvaged 计算降级保留，issues 保留最多 20 条问题。
- EventSource 增加 diagnostics，其中包含 skippedLines、salvagedLines、rawEvents、truncatedEvents、issues。
- /api/meta.diagnostics 返回相同数据；读取范围复用 partial，必要时附 coverage:'full'|'tail'。诊断字段不能为空推断，只报告已观察的信息。
- raw 截断采用 Event.data.truncated:true 和 originalLength；原日志不变。
- 若新增类型或字段，请在任务报告记录确切签名，供 Task 3 使用。

- [x] **Step 1: 测试错误丢弃与降级的不同计数。**

```ts
test('坏 JSON 被丢弃，未知类型保留为 raw', () => {
  const badKind = { v: 1, seq: 0, t: 0, run: 'r', session: 's', agent: 'a', kind: 'future', data: {} }
  const parsed = parseNdjson('not json\n' + JSON.stringify(badKind) + '\n', true)
  assert.equal(parsed.skipped, 1)
  assert.equal(parsed.salvaged, 1)
  assert.equal(parsed.events.length, 1)
})
```

运行 `node --test test/ndjson.test.ts test/diagnostics.test.ts`，确认旧代码不能满足诊断要求。用临时文件验证重复 reload 不重复累计、后续行号相对全文件、半行补全前后行为、20 条问题上限、截断标志。测试 HTTP metadata，而非检查源码含某个字符串。

- [x] **Step 2: 保留诊断并贯通缓存与界面。**

```ts
// 每次增量读取仅合并本次新数据的诊断。
diagnostics.skippedLines += parsed.skipped
diagnostics.salvagedLines += parsed.salvaged
diagnostics.issues.push(...parsed.issues.slice(0, Math.max(0, 20 - diagnostics.issues.length)))
```

在 NdjsonTail 记录累计行数，生成全文件行号；在数据源汇总 raw/truncated。worker 与快照交付同一诊断，更新受影响的缓存格式。界面展示读取范围、非零诊断和有限问题明细，正常事件继续可用；切换会话重置旧信息。安全转义诊断文本，保留原有加载全部按钮。

- [x] **Step 3: API、实时、回归验证与提交。**

运行聚焦测试和 `npm run typecheck`；修正后运行一次 `npm test`。报告记录新增接口、红/绿证据及缓存一致性证据。本地提交 `feat(diagnostics): 显示解析问题与日志读取范围`。

### Task 3: 增加失败导航与详情定位

**Files:**
- 修改 src/projector.ts、src/server.ts；必要时新增 src/failures.ts 作为导航纯函数。
- 修改 web/app.js、web/index.html、web/style.css；为导航状态建立小模块优于继续增加大段代码。
- 新增 test/failure-navigation.test.ts，更新 test/projector.test.ts 与实际 API 测试。
- 合成样例可放 fixtures/reliability-demo.ndjson；截图由控制器最终验收生成。

**Interfaces:**
- 失败类型仅 error 与 tool.result(ok:false)；按 seq 排序。
- Index 增加 failures:Event[]，buildIndex 和 extendIndex 一致维护。
- GET /api/failures?direction=first|next|previous&seq=N 返回 `{count:number,index:number|null,event:Event|null}`；first 可省 seq；其他缺 seq 可按时间/当前上下文明确默认，必须在实现报告写明。
- 非法方向、负数/小数/非数 seq 返回 400；没有目标返回 event:null，不循环。
- /api/meta 添加 failureCount，快照应携带该字段或失效重建。
- GUI 有首次、上一个、下一个失败按钮，点击暂停并打开对应事件详情；同时间戳以选中 seq 为游标，会话切换重置游标。

- [x] **Step 1: 用手工排序的失败事件测试边界。**

```ts
// 构造两个 t=1000、seq 分别为 3 和 4 的失败，中间/后面混入未知返回。
// API first 返回 seq=3；next&seq=3 返回 seq=4；previous&seq=4 返回 seq=3。
// next&seq=4 返回空；没有失败时 count=0；错误参数返回 400。
```

用真实 startServer 与 fetch 验证 HTTP 响应；node:test 中用受控临时目录和合成日志，不读取真实用户会话。追加一条失败后验证索引和 API 更新，错误和未知不能混淆。先运行 `node --test test/failure-navigation.test.ts` 观察预期失败。

- [x] **Step 2: 建索引、接 API、连接现有详情与播放器。**

```ts
const isFailure = (e: Event) => e.kind === 'error' || (e.kind === 'tool.result' && e.data['ok'] === false)
// build/extend 时按事件顺序追加失败；按 seq 二分定位，不能只按时间查找。
```

导航只取目标 payload，避免浏览器预加载全部事件。空集合和边界禁用对应按钮，中文 aria-label，现有键盘操作继续可用。手动 seek、播放、会话切换重置或更新游标，异步响应不能把旧会话详情写进新会话。若失败与其他事件同时间戳，详情仍选择指定 seq。

- [x] **Step 3: 聚焦、回归、类型与提交。**

运行 `node --test test/failure-navigation.test.ts test/projector.test.ts` 和 `npm run typecheck`，再运行一次 `npm test`。报告浏览器可操作的入口、相关选择器、同时间戳与实时证据；本地提交 `feat(replay): 按事件顺序定位首次和前后失败`。

### Task 4: 版本文档与本地验收交付

**Files:**
- 修改 package.json、package-lock.json 的版本为 0.2.0。
- 修改 README.md、README.en.md、CHANGELOG.md、CHANGELOG.en.md。
- 创建 docs/releases/v0.2.0-acceptance.md，记录完成项目、验证命令/结果、浏览器证据路径、限制和本地提交。
- 合成截图 docs/reliability-dark.png、docs/reliability-light.png、docs/reliability-narrow.png 由控制器提供并纳入记录。

**Interfaces:**
- 文档对应 Tasks 1–3 实际 API/CLI/UI，不宣传未完成功能。
- v0.2.0 是本地待发布版本，不写成已远端发布。
- 不设置自动化；不做 remote write；后续导出/适配器扩展只放明确的后续建议。

- [x] **Step 1: 对照实现更新双语文档。**

记录成功/失败/未知、等待结果、缺价差额、诊断含义与失败导航操作。更新事件类型数量的旧描述与当前 KINDS 相符。保留现有已知限制。

- [x] **Step 2: 控制器执行端到端验收。**

依次确认 `npm test`、`npm run typecheck`、`npm run build`；运行 `bash scripts/verify-pack.sh`。使用合成数据启动本地 UI，检查暗/亮/窄屏、首次和前后失败、空/边界、切换、未知成本、解析诊断、实时追加；保存截图。

运行 `npm run bench` 并保存本机样本；对照相同环境基线，调查明显退化。UI 变更后对 replay、overview、compare 做现有对比度检查。发现真实缺陷先补测试再修复，然后复跑受影响检查。

- [x] **Step 3: 审阅与验收记录。**

根据真实结果填写验收文件，未完成检查明确标注；本地提交 `docs(release): 记录 v0.2.0 功能与验收证据`。完成整分支审阅后修正重要发现并复查，向用户交付工作区路径和验收结果。

**完成记录（2026-12-04）：** 产品冻结于 `2ee6754e21f07faada34fff8a62e9c3ea97595bf`。
Node 24.18.0 / 22.19.0 各 168 / 168 通过，类型、构建、安装包均通过；插件载荷 581 KB。
真实浏览器 11 条记录无错误，6 张截图已查看；三页双主题对比度共 102 项零失败。
最终性能使用独立进程、排除预跑后的三轮交错配对，记录额外统计与配对开销。
整分支审阅发现的 3 项 Important 已修复，独立复查 `d04dace..2ee6754` 全部 ADDRESSED，
新增 Critical / Important / Minor 均为 0。完整结果见 [验收记录](../../releases/v0.2.0-acceptance.md)。
工作区与本地分支保留，本地待发布，无远程写入、main 合并或定时任务。
