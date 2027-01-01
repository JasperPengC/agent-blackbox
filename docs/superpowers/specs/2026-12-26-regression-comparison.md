# 可靠性前后回归比较规格

日期：2026-12-26。它是“本地证据到回归闭环”的第三块，使用稳定 fingerprint snapshot 比较同一批本机日志在不同 Blackbox 版本/实现下的可观察差异，并继续支持脱敏 case verify。快照刻意不包含 session refs，因此程序无法验证两份快照的日志集合相同；CLI/UI 必须要求使用者明确确认同一会话集合。

本轮发行验收范围是核心 npm 包与独立 DSH 插件的本地候选。独立 macOS 客户端的分发、签名、公证和自动更新不属于本 spec 的门禁。

## Snapshot

可靠性报告可导出 schema v3 `.blackbox-reliability.json` snapshot，字段只包含 schemaVersion、patterns（稳定 fingerprint、kind、allowlisted dimensions、occurrenceCount、sessionCount、repeated）和 coverage 汇总。coverage 同时报 `rawEvents` 总数与 `opaqueRawEvents` 未识别 raw 数，并以 `sourceIntegrityIssues` 计数 DSH 全量文件无法从字节 0 完整解码至稳定 EOF 的情况；明确 allowlist 的 DSH `dsh-internal` 和严格校验器生成的 `dsh-schema-projected` 标记不计为 opaque，其他 raw 均计为 opaque。snapshot 不含 source file、项目名、session ID、seq、event payload、绝对时间或错误正文。排序按 fingerprint 稳定；同一输入生成逐字节相同的 snapshot。schema v1/v2 不兼容，比较器必须拒绝并要求使用兼容 schema 重新导出；session-set 确认不能覆盖 schema mismatch。

DSH projection 只接受从官方 `@deepseek-ai/dsh@0.4.0-rc.2` 核对、并与 `0.4.1-alpha.1` 对应子包 schema 对照的精确子集：`compaction/summary` 需满足固定 envelope/data/block 形状并声明 `llmStreamCall: true`，投影不保留摘要、输出或调用正文；`developer/message` 仅接收 `tool-registry` source、非空精确 `tool-addition` / `tool-removal` blocks、`surfaceOp: "append"`、没有 `sourceEventSeqs`，且 `headerSeq` 只在存在 tool addition 时出现并早于当前 seq；`model/selection` 仅接受已知 envelope/data 字段、有效原生 seq/time、非空 provider/model 和可选非空 `reasoningEffort`。模型选择投影只保留事件类型与原生 seq，不复制路由值，也不生成 `llm.activity`，因为它只表示下一步选择而非请求事实。

`approval/asked` 与 `approval/decided` 只在稳定完整源上、全会话每个审批 id 恰好配对一次、asked 先于 decided，且给出 `callId` 时能唯一匹配此前相同 callId/toolName 的 `tool/call` 后投影。输出只保留 phase 和官方闭集 outcome（`allowed-once`、`rejected`、`cancelled`、`unavailable`），不复制 id、callId、toolName 或 reason。`image/offload` 只在稳定完整源上按有序 surface 验证：每个 target 是当时仍在 surface 上的 `user/message` 或 `tool/result`，source seq 早于 offload；target 唯一，索引非空、递增、在对应 message 的 image occurrence 范围内，且没有重复或已 offload 的索引。marker 只保留原生 offload seq、target seq 与 image indexes。审批或图片事件族任一关联失效时整组继续 opaque；raw 到 marker 无法一一映射时也整组不投影。其他未知字段和错形状继续保留为 opaque raw。没有完整 surface / source 证据的 `developer/message replace` 与 source refs 继续 opaque；该 allowlist 不是 DSH parser 的替代品。

DSH persistence/catalog marker `compaction/start`、`compaction/end`、`session/end-seed`、`session-log-deepseek/delivery-accepted`、`compaction/prune`、`goal/change`、`subagent/descriptor` 与 `team/task` 只在稳定完整源上投影。所有类型都要求严格 envelope、原生整数 seq/time 与闭合字段集合；嵌套 object 也使用逐层字段 allowlist。`compaction/start` / `end` 的 turn 只接受 session seq 或 null；end-seed 的 `inherited` 只允许省略或 literal `true`。`compaction/prune` 要求 `shadowedRange`、有序 `shadowedSeqs` 和 token count 符合闭合 schema；解码器维护 surface seq 列表，要求 shadowed range 对应当时 surface 中完全相等的连续 span，且紧邻的下一条 surface event 必须是覆盖同一 range 的 `replace`，其 `sourceEventSeqs` 须引用该 shadowed span。`goal/change` 的 snapshot/clear 两种变体分别校验闭合嵌套 goal/ref 与 blocked-reason 结构；`subagent/descriptor` 按 `continuable` / `one-shot` 模式校验对应字段与嵌套 tool restriction；`team/task` 按 version 2 校验闭合 task 对象、状态枚举和 string arrays。每个事件 type 中任一记录错形状、关系不成立，或 raw 到 marker 无法按原生 seq 唯一映射时，该 type 整组不投影。成功投影只保留 type 与原生 seq，不携带 compaction/goal/task identity、objective、description、persona、provider、message、error、session reference 或其他 payload，也不推断压缩、目标、agent/task 或交付状态。未知字段和未验证的 schema 变体继续计入 opaque coverage。

历史 DSH team roster/mailbox 记录 `team/member`、`team/message/queued`、`team/message/delivered` 已由官方 Team 投影忽略。只接受观察到的 version 2 严格形状子集：member 的 context/phase 与必要字符串字段、queued 的必要消息字段及 text content blocks、delivered 的 message/target/team ID；每种 type 中任一行带未知字段或错形状时，该 type 全组保持 opaque。marker 只保留事件 type 和原生 seq，绝不保留团队、成员、消息正文或目标 ID；queued 与 delivered 独立标记，不推断配对或送达。所有 catalog marker family 均采用同样的 type+seq 脱敏投影边界。

## 比较

`compareReliabilitySnapshots(before, after, { sameSessionSet })` 按 fingerprint 全外连接，输出 baseline/candidate count、差值和 `new`/`increased`/`decreased`/`unchanged`/`not_observed`。差值只陈述 observation count 变化。coverage 中任何未识别 raw、截断、解码问题、未扫描或 partial 会话都阻止比较；已知 DSH 内部遥测本身不阻止比较。未明确确认同一 session 集合、任一侧 coverage 不完整、skipped/partial 计数不同或 schema 不匹配时，comparison 设 warning 并不可比；界面须区分“尚未确认同一会话集合”和“覆盖不完整或不一致”，确认仅是调用者声明，工具不会验证该声明。

CLI：

- `blackbox reliability snapshot --out <file> [--runtime …] [--limit …]`
- `blackbox reliability compare --before <file> --after <file> --same-session-set [--json] [--fail-on-increase]`
- `blackbox case verify <case.json>` 继续作为固定分类回归门。

命令不会上传文件。snapshot 输出明确使用新文件并设为 0600；compare 对输入只读。`--fail-on-increase` 仅在用户确认 session 集合相同且 coverage 可比时，遇到模式数量增长才返回 1；无增长返回 0，未确认或格式/coverage 不可比返回 2。没有该 flag 时，比较命令返回 0，但 JSON/UI 会显示不可比原因。

## 界面

可靠性页支持下载当前 snapshot，导入用户选择的 before/after snapshot 并展示差值、覆盖提醒和空态。使用者需勾选“我确认两份快照来自同一批会话”后才可得到可比结果；该确认无法由工具自动验证。文件读取在浏览器本地完成，不发送 snapshot 内容到服务器。页面不把 count 减少文案写成“已修复”，使用“当前记录减少/未观察到”。

主回放 UI 必须持续显示会话时长、工具调用耗时、时间轴与会话对比入口。刷新 live 数据或完成 snapshot 索引补齐后，要重新计算空工具状态，不能让工具瀑布或最近事件区停留在旧的隐藏状态。窄屏可将次要分析项折叠，但必须提供可见的展开入口访问 token 曲线、阻塞归因与会话构成；时间轴需要有足够高度显示活动区与刻度。矮屏展开分析时不能把工具瀑布压缩到不可操作，应让分析区覆盖呈现，并保留滚动访问。

## 验收

- 相同 snapshot 得到全 unchanged、0 diff；新模式、增加、减少、消失分别得到稳定结果。
- 对相同输入、不同文件名、不同机器临时目录生成一致结果；来源路径和 session ID 不得进入 snapshot。
- schema version mismatch、畸形 JSON、负数/非整数计数被拒绝；partial coverage 与 skipped changes 明确标不可比。
- `sourceIntegrityIssues` 为非零时 comparison 不可比；完整 DSH 源要求从字节 0 读至无游离字节的稳定 EOF。
- `--fail-on-increase` 的通过、增长失败、不可比三类退出码各有 CLI 集成测试。
- 浏览器选取 before/after 文件后显示变化和 coverage warning；取消/损坏文件不泄漏内容、不误显为零。
- 真实 DSH snapshot 只在 coverage 完整且兼容时作为真实前后比较依据；coverage 不完整时必须拒绝结论并明确记录 warning。不提交 snapshot 或 session refs。
- 跨版本验收若遇到 schema v1 baseline，可在验收脚本中使用 baseline 版本自己的 decoder 重新读取同一 cohort、审计每条 raw marker，再生成仅供该次验收的 v2 投影；不得改变 baseline patterns 或丢弃未识别 raw。原始 v1 仍须被产品 comparator 拒绝；投影后 coverage 不完整时仍必须阻断。
- approval/image-offload baseline raw 与 candidate marker 按每个 session 的原生 seq 一一核对；正例与关系断裂、替换 surface、重复/越界 image index、不完整源等反例必须覆盖。
- 历史 team roster/mailbox raw 与脱敏 marker 按每个 session 的原生 seq 一一核对；每个事件族都要覆盖严格正例、未知字段/错形状整组拒绝和 payload 不泄漏，并确认 queued 不推断 delivered。
- `compaction/prune`、`goal/change`、`subagent/descriptor` 与 `team/task` 要覆盖正反 schema、nested unknown fields、每 type all-or-none rejection 和 payload 不泄漏；prune 还要覆盖 surface span 不一致、缺少立即相邻 replace、replace range/source citations 不匹配等关系反例。
- 相同 coverage 计数但缺少同会话集合确认的两份 snapshot 必须标为不可比；通过调用者明确确认后才继续执行 coverage 门禁。
- 修复前后真实 DSH 回归若没有目标模式正例，acceptance 必须把真实 oracle 的检查数、预期正例数、产品正例数和差异数分开报告；零正例不得表述为真实修复收益。目标规则仍需在同一固定正例 fixture 上证明 baseline 失败、candidate 与独立 oracle 一致，并继续用反例确认后续 activity 撤销观察。
- 真实 cohort 产生正例需要新的 DSH provider retry 或人为终止正在运行的会话时，不作为只读验收步骤；记录为真实覆盖边界。全量日志中的 opaque raw/truncation/tail 仍必须按 coverage 门禁阻断，不能由 fixture 结果覆盖。
- 没有符合标准的真实生产 retry-positive 会话时，记录 oracle 检查数、预期/产品正例和差异；受控 DSH-runtime 正例不能替代真实生产证据。
- 全量跨版本验收可另用 acceptance-only full read 检查默认 tail 窗口以外的日志；这不能改变交互式产品的默认读取策略，也不能豁免剩余 opaque raw、truncation 或 decoder issue。
- DSH 插件兼容声明按 runtime 版本限定，并在每轮验收开始时重查官方 npm `latest` / `next` 与 Node engine。对最新精确 runtime 版本，应在隔离 profile 下安装打包插件并验收 CLI、认证和路由，再记录浏览器实际渲染的 viewport；旧 runtime 的窄屏/主题结果不能冒充新 runtime 的覆盖。Web-profile 路由和渲染验收不等于 DSH 桌面宿主验收，桌面宿主中的真实 retry 卡片、主题切换与窗口尺寸必须单独记录。
- retry-positive UI 验收必须由 DSH runtime 在只监听 loopback 的 stub provider 上写出会话，再放入独立的 `HOME` / `DSH_HOME` / 桌面宿主 `user-data-dir` 供 UI 加载；不得向当前用户 profile 添加测试会话或切换到真实会话来冒充正例。CLI oracle 命中 1 不等于 UI 卡片已显示；需在页面实际确认卡片与非空瀑布。
- 若官方 npm `latest` / `next` 与本机最新 DSH 桌面应用包使用不同 DSH runtime 版本，要分别记录两者并各验其可覆盖的宿主功能；任何一方都不能替代另一方的桌面/网页证据。
- 回放 UI 的宽屏与窄屏验收应核对核心区域实际可见高度和工具数据更新后的布局；至少覆盖 1280×720、390×844、390×600 与 390×480，并验证矮屏展开分析不会压缩回放区。仅检查没有横向溢出不足以证明耗时、时间线或对比入口可用。

## 独立 DSH 插件候选包

- `integrations/dsh-plugin` 是主仓维护用的私有开发副本，不能代替 `dsh-agent-blackbox` 独立仓的分发产物验收。
- 独立仓必须从明确指定的主仓 checkout 同步构建后的 `dist`、`web` 和必要 fixture；保留独立插件自己的宿主入口、仓库信息和包名。
- 候选包版本必须高于已发布 `0.2.0`，DSH peer range 仅列精确验收过的 runtime 版本；双语 README 与 changelog 需要说明内置核心版本、功能和覆盖边界。
- 独立仓测试与解包后的 tarball 安装 smoke 必须确认 retry/reliability 的核心模块、页面资源与宿主挂载/API 可用。主仓私有 tarball 或独立仓源码测试不能替代独立包 tarball 的检查。
- 本地候选验证不授予推送、打 tag 或发布权限；真实日志 coverage 阻断以及未验证的 DSH 桌面宿主范围须原样保留。

## 非目标

不做因果归因、统计显著性、自动生成修复建议、在线评估服务、CI 云端连接、版本遥测或自动应用修改；不验收独立 macOS 客户端分发、代码签名、公证或自动更新。
