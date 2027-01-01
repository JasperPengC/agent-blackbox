# 跨会话可靠性模式规格

日期：2026-12-26。它是“本地证据到回归闭环”的第一块，复用现有 native-session adapters、DSH retry index 和本机 overview worker。

## 用户目标

用户想从多次 agent 会话中发现重复出现的可观察问题，并能从汇总回到原始会话证据。产品只说明记录里出现了什么，不猜原因、不把未知结果说成失败或成功，也不声称某项改动已经修好问题。

## 首版信号与分组

只收集下列稳定信号：

- `tool_failure`：`tool.result.data.ok === false`。
- `tool_unknown`：`tool.result.data.ok` 不是 boolean。
- `retry_incomplete`：DSH 重试诊断状态为 `incomplete`，且不是 partial tail 缺失前序 scheduled/started 造成的边界伪象。partial session 中只纳入 scheduled 与 started 都在当前范围内、且可见结构问题成立的 occurrence；只有一个 phase 的 partial record 不计为 confirmed issue。
- `retry_started_no_activity`：完整文件范围中存在可唯一配对的 scheduled→started，按 DSH source seq 检索到 EOF 仍无 `llm.activity` attempt/message。它是右删失、可被后续 append 撤销的暂时观察，evidence 必须带 `observedThroughSeq`，UI 用“截至当前记录未观察到活动”表述。partial tail 不计入该模式。这里只把 agent 的 `assistant/attempt` 与 `assistant/message` 事件算作活动；明确 allowlist 的 DSH 内部遥测（包括 `web/deepseek-search-llm-request` 和 `session/title-llm-request`）即使名称含 LLM request 也不算 agent activity，且不阻断这项观察。未知 raw、截断或 decoder issue 可能隐藏 activity，仍须阻断。

scheduled-only 和 `activity_observed` 可以作为详情证据，但不计入问题模式。模式 fingerprint 由信号类型、runtime 以及适用的工具名、provider、结构化 failure code/status 组成。错误正文、prompt、message、工具参数和输出不参与 fingerprint、不进入模式摘要。任意文本字段先经过有长度上限的 allowlist normalization；不符合规则的值合并到 `other`。

一条 occurrence 对应一个工具结果或一个 DSH retry group。重试只有完整 `(run, session, retryId, turn, step, retry)` 关联键才能将 scheduled 与 started 归为同一个 occurrence；缺少任一关联字段时保留 phase-level observation，不依据相邻 seq、时间、provider 或相同 turn/step 猜配。每个 retry group 对每种 issue 最多计一次。`occurrenceCount` 统计 occurrence；`sessionCount` 按 source file owner 去重。只有 `sessionCount >= 2` 才标为 repeated；同一会话里反复出现不冒充跨会话重复。fingerprint ID 是规范化维度的稳定摘要，不暴露会话 ID。

模式可附最多 12 条本机证据引用：runtime、session ID、源文件、event kind、Blackbox seq 和可用的 DSH source seq。引用仅用于本机 API/UI 跳转，不进入后续 case bundle 或 portable snapshot。每条 evidence 独立归属一个 source file；扫描父/子 DSH 会话时不再次合并子会话，避免重复计数。跳转使用 event seq 精确读取和选择事件，不依赖可能重复的 timestamp。

## 覆盖与 API

`scanReliability({ roots?, runtime?, limit?, evidenceLimit? })` 返回 `{ patterns, coverage }`。coverage 至少含 discovered、scanned、skipped、partial 和限制说明，并分别记录 full/tail 文件覆盖、raw 总数、opaque raw、truncated/decoder issue 数；敏感诊断正文不返回。`rawEvents` 保留全部 raw 数量；只有 adapter 明确标记的 DSH `dsh-internal` allowlist 排除在 `opaqueRawEvents` 之外，其他 raw 均计为 opaque。当前只检查 adapter 可解码的已捕获范围；超过原生读取上限的会话标成 partial，不得把未读区间解释为零问题。打不开或过大的文件计入 skipped。超出 limit 的 discovered 会话也说明为未扫描，不得显示为零问题。

新增 worker-backed `GET /api/reliability`，支持 runtime、limit 和显式 refresh。第一次扫描返回 loading；并发请求共用同一计算；扫描错误明确返回，不能伪装成空结果。API 仅监听现有本机服务，不请求外网。

新增可靠性页面，从模式列表展示类型、工具/provider/结构化代码、occurrence 数、distinct session 数和覆盖范围；重复模式优先显示。用户可展开受限 evidence 列表并跳转到会话原事件。页面需区分“无问题模式”“没有可读会话”“扫描未完成/覆盖有限”。不渲染错误原文。

## 验收

- 合成多 runtime 日志验证四类信号、维度 fingerprint、不同 session 去重、同 session 重复、父子 DSH 隔离、每模式 evidence 上限与稳定排序；重试用完整关联键，缺字段不猜配。
- 验证 partial tail 的 started-only 不计 confirmed incomplete/no-activity，完整配对且无 activity 只形成 provisional 观察并带 observed-through 边界；后续补入 activity 后该观察消失。
- 验证 duplicate/missing sourceSeq、next schedule 封闭 activity 窗口、相同 timestamp 仍按 sourceSeq 处理、跨子会话同 key 不串联；上述两类 DSH 内部 LLM request 在 retry window 中不作为 activity，其他已知内部遥测也不阻断观察；未知 raw/truncated/decoder issues 清晰影响 coverage。
- secret-marker 放入所有正文类字段后，pattern JSON 与 fingerprint 均不出现 marker。
- full/tail/skipped coverage 单独验证；partial 结果有明确限制说明。
- API 验证 loading、refresh、参数边界、异常、会话引用合法性和重复请求不重复计数。
- Chrome 验证重复/单次/空/有限覆盖、过滤、展开证据和窄屏；证据链接能打开对应 session seq。
- 真实 DSH 只读扫描与独立 oracle 核对选取的工具结果和 retry occurrence；留存仅匿名聚合计数，不保存会话正文或路径。
- 当用户已有的真实 DSH cohort 没有某个 pattern 的正例时，不要求为了凑样本触发外部 provider 请求或中断用户会话。若需验证 DSH 原生写日志路径，可在独立临时 profile/session 中注册只允许 loopback 的受控 provider，由 DSH runtime 自己写事件；这类结果必须标为受控 DSH-runtime 样本，不能冒充生产 provider 或用户历史样本。候选验收必须同时给出生产日志 oracle 检查数、预期正例数、产品正例数和差异数；生产日志预期正例为 0 时只说明现有日志中未观察到。
- 对缺少生产日志正例的规则变更，门槛包括：固定正例 fixture 上修复前版本失败、候选版本与独立 fixture oracle 一致；条件允许时，以同一份隔离 DSH-runtime 受控 provider 日志运行修复前后版本与独立 oracle，报告各自命中数；后续 activity 会撤销观察；未知 raw、truncation、decoder issue 和 partial tail 仍阻断。生产日志 oracle 与 coverage 门禁仍需独立运行通过。无法提供受控 DSH-runtime 样本时，应清楚说明该边界，不能把固定 fixture 描述成运行时收益。

## 非目标

不做任意文本语义聚类、根因推断、健康分数、自动修复、云端上传、账号、网络遥测、其他 runtime instrumentation 或历史 session 写入。
