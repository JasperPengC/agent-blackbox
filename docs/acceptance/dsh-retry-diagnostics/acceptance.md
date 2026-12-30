# DSH 重试诊断本地验收

最后复验：2026-12-30（在 `feat/evidence-regression-loop` 重跑数据 oracle）。原始实现分支：`feat/dsh-retry-diagnostics`。真实数据文件只读；验收产物仅含匿名聚合计数。

## 产品行为

- DSH 的 `llm/retry` / `llm/retry-started` 分别显示为调度和启动；`assistant/attempt`、`assistant/message` 作为明确区分的后续活动证据。后续活动不代表任务成功。
- 关系要求完整的 run/session、retryId、turn、step、retry，调度源序号早于启动。缺字段、重复阶段、顺序矛盾或下一活动不唯一时标成不完整。只关联同 session/turn/step 内、启动后的第一个活动，并在下一次重试调度处截止。
- 原生 `sourceSeq` 与 Blackbox API `seq` 同时保留；诊断派生索引不保存正文、prompt、stream 或工具参数。新的事件缓存和首屏快照版本均为 v7。
- `/api/retries` 支持回放时刻、limit、file/full 与 session；无效参数返回 400，冷启动等待真实索引，完整/尾部范围在响应中明确说明。
- 重试页签支持搜索、展开三阶段证据、查看两种序号并跳转。UI 实测回放停在调度时仅显示“已调度”，没有提前披露启动或活动。

## 真实 DSH 会话

可复现命令：`npm run typecheck && node scripts/accept-dsh-retries.ts`。

本机扫描了 101 个 DSH 会话、260,824 条有效源记录，其中 48 个会话含重试。源日志有 2,859 条调度、2,858 条启动，按 session/retryId/turn/step/retry 得到 2,858 组完整配对、1 组仅调度；没有仅启动、重复阶段、无效 JSON、重复源序号或不完整配对键。适配器输出调度/启动数量完全相同；查询索引输出 2,859 条，其中 2,858 条观察到后续活动、1 条仍是已调度。后续活动共 3,326 条 attempt、38,125 条 message。

独立原生序号 oracle 与适配器/索引的 phase、source seq、元数据字段、活动类型与 seq、状态分类比较差异均为 0。序号重复按每个会话的全局原生 seq 检查，计数为 0。真实父子合并检查 9 个含重试父会话、1,573 条记录与 4,717 个调度/启动/活动 evidence（其中 1,572 个 activity evidence）；parent 与 catalog 实际引用并被合并的 child raw rows 均纳入。完整 `(run, session, retryId, turn, step, retry)` key、status 和 phase evidence 多重集差异均为 0，raw evidence 丢失/重复/错 owner/runtime/type/source seq 差异为 0。脚本把关键错误计数显式初始化为 0，发现非零问题时以失败退出。

同一脚本另选一条不含子会话、重试数不超过 500 且含后续活动的真实 DSH 会话，独立解码后启动 loopback HTTP 路由，请求 `/api/retries?full=1&limit=500`，逐项比较总数、key、状态、调度/启动源序号和活动类型/源序号。该会话返回 HTTP 200、`full` 范围、加载完成，1/1 条记录都观察到后续活动；产品与 oracle 完全一致，差异为 0。2026-12-30 最终重跑的合并索引 3 次全量 query p50 为 62.559 ms，p95 为 70.277 ms。

聚合详情见 [`local-sessions.json`](local-sessions.json)。运行时输出文件以 `0600` 权限创建；仓库中的副本只含匿名聚合计数，已检查不含路径、会话正文、工具参数和凭据。重试错误文本是产品中可见的源证据；本验收文件不复制这些文本。

## 合成与界面验收

定向回归包含配对与缺字段、started-only、重复调度、错序、同时间戳、run/session/turn/step 隔离、活动窗口截止、全量与增量等价性、事件缓存/快照失效和查询规模测试。API 回归还直接核对 `/api/retries` 的 full 与 tail coverage 元数据。规模测试使用 2,800 次 retry 与 40,000 条 activity，单次查询 58–76 ms，结果仍为 2,800 条且只将末条标为观察到活动。

用合成 NDJSON 通过本地 HTTP 与 Chrome 验收列表、调度/启动/活动序号、详情 drawer、跳转、搜索、无匹配状态、回放过滤、暗/浅主题和 390px 窄屏。窄屏下仍可打开事件面板并阅读完整重试卡片。合成页面只使用 `fixture-*` ID 与虚构错误，不包含真实 DSH 内容。空态与“仅尾部已加载”提示另由纯行为测试覆盖；未保存截图或会话内容。

## 红绿和最终检查

- 首次 API 测试运行在路由实现前返回 404，定向用例按预期失败；添加路由后 API 用例通过。
- 迭代时发现目录夹具被 zstd reader 当作可恢复的空实时源，原本不能覆盖解码失败响应；改为注入失败状态，HTTP 500 回归通过。另补 `.5`、`1.`、`1e2` 的有效时间参数用例，确认仍拒绝空白、hex、NaN 和负数。
- 核心与 UI 独立提交分别为 `704f5a3`、`19e7ec8`；真实日志验收脚本与脱敏 JSON 为 `a30db29`。
- 最终代码回归：`npm test` 205/205；`npm run typecheck`、`npm run build`、`npm run plugin:pack` 均退出 0；插件 payload 623 KB。`git diff --check` 通过。

## 左侧指标面板宽度迭代

2026-12-26：用户截图指出左侧指标卡片没有随面板变窄。根因是 760px 以下把 `.rail` / `.kpis` 切成横向 flex 滚动条，导致第二张 KPI 卡在嵌入面板中被截断；桌面和中等窗口的 rail 宽度也固定在断点值。

修复后桌面 rail 用 `clamp()` 随视口在 160–216px 范围收缩；760px 以下改为全宽、可收缩的两列 KPI 网格。使用合成会话通过本地 HTTP 和 Chrome 在 1920、1241、1180、980、760、560、446、390px 宽度实测：rail/KPI 卡片边界全部在容器内，卡片等宽，无 rail 横向滚动或页面横向溢出。用户截图对应的 446px 视口下 KPI 区宽 430px、两卡各 212px，完整并排显示；390px 下两卡各 184px。长副标题仍以省略号收束。

窄屏真实视觉复核在 Chrome 完成。真实 DSH 当前打开的是指向此 worktree 的开发链接，宿主面板已显示当前会话；此次未保存截图或真实会话内容。窄屏尺寸的视觉结果以合成会话 Chrome 实测为准。
