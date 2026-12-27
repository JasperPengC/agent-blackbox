# 可靠性前后回归比较规格

日期：2026-12-26。它是“本地证据到回归闭环”的第三块，使用稳定 fingerprint snapshot 比较同一批本机日志在不同 Blackbox 版本/实现下的可观察差异，并继续支持脱敏 case verify。快照刻意不包含 session refs，因此程序无法验证两份快照的日志集合相同；CLI/UI 必须要求使用者明确确认同一会话集合。

## Snapshot

可靠性报告可导出 schema v2 `.blackbox-reliability.json` snapshot，字段只包含 schemaVersion、patterns（稳定 fingerprint、kind、allowlisted dimensions、occurrenceCount、sessionCount、repeated）和 coverage 汇总。coverage 同时报 `rawEvents` 总数与 `opaqueRawEvents` 未识别 raw 数；明确 allowlist 的 DSH `dsh-internal` 标记不计为 opaque，其他 raw 均计为 opaque。snapshot 不含 source file、项目名、session ID、seq、event payload、绝对时间或错误正文。排序按 fingerprint 稳定；同一输入生成逐字节相同的 snapshot。schema v1 不兼容，比较器必须拒绝并要求使用兼容 schema 重新导出；session-set 确认不能覆盖 schema mismatch。

## 比较

`compareReliabilitySnapshots(before, after, { sameSessionSet })` 按 fingerprint 全外连接，输出 baseline/candidate count、差值和 `new`/`increased`/`decreased`/`unchanged`/`not_observed`。差值只陈述 observation count 变化。coverage 中任何未识别 raw、截断、解码问题、未扫描或 partial 会话都阻止比较；已知 DSH 内部遥测本身不阻止比较。未明确确认同一 session 集合、任一侧 coverage 不完整、skipped/partial 计数不同或 schema 不匹配时，comparison 设 warning 并不可比；界面须区分“尚未确认同一会话集合”和“覆盖不完整或不一致”，确认仅是调用者声明，工具不会验证该声明。

CLI：

- `blackbox reliability snapshot --out <file> [--runtime …] [--limit …]`
- `blackbox reliability compare --before <file> --after <file> --same-session-set [--json] [--fail-on-increase]`
- `blackbox case verify <case.json>` 继续作为固定分类回归门。

命令不会上传文件。snapshot 输出明确使用新文件并设为 0600；compare 对输入只读。`--fail-on-increase` 仅在用户确认 session 集合相同且 coverage 可比时，遇到模式数量增长才返回 1；无增长返回 0，未确认或格式/coverage 不可比返回 2。没有该 flag 时，比较命令返回 0，但 JSON/UI 会显示不可比原因。

## 界面

可靠性页支持下载当前 snapshot，导入用户选择的 before/after snapshot 并展示差值、覆盖提醒和空态。使用者需勾选“我确认两份快照来自同一批会话”后才可得到可比结果；该确认无法由工具自动验证。文件读取在浏览器本地完成，不发送 snapshot 内容到服务器。页面不把 count 减少文案写成“已修复”，使用“当前记录减少/未观察到”。

## 验收

- 相同 snapshot 得到全 unchanged、0 diff；新模式、增加、减少、消失分别得到稳定结果。
- 对相同输入、不同文件名、不同机器临时目录生成一致结果；来源路径和 session ID 不得进入 snapshot。
- schema version mismatch、畸形 JSON、负数/非整数计数被拒绝；partial coverage 与 skipped changes 明确标不可比。
- `--fail-on-increase` 的通过、增长失败、不可比三类退出码各有 CLI 集成测试。
- 浏览器选取 before/after 文件后显示变化和 coverage warning；取消/损坏文件不泄漏内容、不误显为零。
- 真实 DSH snapshot 只在 coverage 完整且兼容时作为真实前后比较依据；coverage 不完整时必须拒绝结论并明确记录 warning。不提交 snapshot 或 session refs。
- 跨版本验收若遇到 schema v1 baseline，可在验收脚本中使用 baseline 版本自己的 decoder 重新读取同一 cohort、审计每条 raw marker，再生成仅供该次验收的 v2 投影；不得改变 baseline patterns 或丢弃未识别 raw。原始 v1 仍须被产品 comparator 拒绝；投影后 coverage 不完整时仍必须阻断。
- 相同 coverage 计数但缺少同会话集合确认的两份 snapshot 必须标为不可比；通过调用者明确确认后才继续执行 coverage 门禁。
- 修复前后真实 DSH 回归若没有目标模式正例，acceptance 必须把真实 oracle 的检查数、预期正例数、产品正例数和差异数分开报告；零正例不得表述为真实修复收益。目标规则仍需在同一固定正例 fixture 上证明 baseline 失败、candidate 与独立 oracle 一致，并继续用反例确认后续 activity 撤销观察。
- 真实 cohort 产生正例需要新的 DSH provider retry 或人为终止正在运行的会话时，不作为只读验收步骤；记录为真实覆盖边界。全量日志中的 opaque raw/truncation/tail 仍必须按 coverage 门禁阻断，不能由 fixture 结果覆盖。

## 非目标

不做因果归因、统计显著性、自动生成修复建议、在线评估服务、CI 云端连接、版本遥测或自动应用修改。
