# 核心实现记录

核心路径新增 `llm.retry` / `llm.activity` 规范事件，并在 `ix.agg.retries` 保存脱敏诊断证据。导出 `createRetryIndex`、`feedRetryEvent`、`queryRetries`；查询返回 spec 固定的 `{ total, records }`。DSH 原生序号同时保存在 `data.source.seq` 与事件 `sourceSeq`，API 事件 `seq` 保持独立。

配对要求 run、session、retryId、turn、step、retry 完整，调度原生序号早于启动。重复阶段、缺字段、错序、重叠活动或重复活动序号报告 `incomplete`。只在启动之后、相同 session/turn/step、下一调度之前选取唯一的最早 assistant 活动。attempt 仅表示活动证据，不推导成功。活动索引只保存活动类型和来源元数据，不保留正文、prompt、stream 或工具参数。全量构建与增量扩展共用 `feedAgg`。

缓存版本由 v6 升到 v7，事件缓存和首屏快照同步失效。DSH 子会话合并保留两个新 kind 与原生序号。projector 的 reducer 对新 kind 不迁移 agent 状态，工具成败统计不变。

测试证据：首次运行 `node --test test/dsh-retry.test.ts test/retry-diagnostics.test.ts` 因缺少 `src/retry-diagnostics.ts` 以模块解析错误失败。实现后原测试 16/16 通过。后来审查发现逐重试扫描全部活动会造成乘积复杂度，已改为按 run/session/turn/step 建桶、排序并二分查找下一调度和活动。性能回归用 2,800 次 retry 和 40,000 条 activity，单次 query 58–76ms，结果符合 2,800 条记录且仅最后一条观察到活动。主线程独立运行 `decodeSessionEvents(full) + buildIndex + queryRetries` 扫描 99 个真实 DSH 会话，所有会话 query 合计 50.3ms，单会话平均 0.51ms，最慢单会话 17.1ms（75,639 条事件、1,307 条重试记录）。合并定向回归 `node --test test/dsh-retry.test.ts test/retry-diagnostics.test.ts test/dsh.test.ts test/projector.test.ts test/event-cache.test.ts test/snapshot-cache.test.ts` 为 48/48，`npm run typecheck` 通过。

并行验收脚本修正后，`npm run typecheck` 通过。真实 DSH 逐条配对一致性、活动关联差异和父子会话核对由独立验收任务补充。
