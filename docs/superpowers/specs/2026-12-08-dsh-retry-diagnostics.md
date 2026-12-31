# DSH 可解释重试与恢复诊断

日期：2026-12-08。目标：在本地 Blackbox 中看清 DSH 为什么调度重试、是否启动、同一步随后出现了什么，并能复查每条证据。

## 证据与范围

本机只读勘查覆盖 99 个 DSH 会话、260,751 条源记录，发现 2,859 次 `llm/retry`、2,858 次 `llm/retry-started`、3,326 次 `assistant/attempt`。这是输入契约验证，不是产品正确性验收。重试原生日志提供 retryId、turn、step、retry、provider、delayMs、failure；`assistant/attempt` 仅证明有 attempt 记录，不能证明请求成功。

首版支持 DSH 明确记录的 LLM 重试与后续活动；不推断工具重试、不生成根因、不自动重放操作。不把 HTTP 状态码映射成未经日志确认的根因，也不把 turn 完成、后续 message 或 attempt 等同任务成功。

## 规范事件

- 新增 `llm.retry`，`data.phase` 为 `scheduled` 或 `started`，严格保留有效的 retryId、retry、maxRetries、provider、mode、policyKey、delayMs 与 failure（message/code/status）。缺字段不填虚构默认值。
- 新增 `llm.activity`，`data.activity` 为 `attempt` 或 `message`。每条 assistant 源事件至多产生一个 activity，即使 message 只有工具块也保留。现有文本、用量事件保持兼容。
- 两类事件的 `data.source` 为 `{runtime:'dsh',type,seq?,turn?,step?}`。原生 seq 和 turn/step 只接纳非负安全整数；无效字段不参与关联。API `seq` 与源 seq 分开，源 seq 在多 agent 合并后不丢失。
- 对 DSH `compaction/summary` 仅做可靠性投影：外层 envelope 和必要 data 字段通过已核对的 DSH schema、且 `llmStreamCall === true` 时，输出不含 summary/rawOutput 的 `llm.activity`，只保留原生类型和 seq。该事件没有同一步的 turn/step，不能满足 step-scoped retry activity；坏结构、未知字段和无模型调用标记继续作为 raw 阻断 coverage。此投影不表示完整 replay 解码。
- 不把 attempt 的 stream、prompt、工具参数或正文复制进诊断数据。错误消息是源证据，可查看；HTML 必须转义。

## 重试诊断契约

配对键严格为 run/session + retryId + turn + step + retry；缺任一键不确定配对。调度必须在原生序号上早于启动。重复 phase 或矛盾顺序记为不完整/歧义，不静默覆盖。父子会话的相同 ID 不得串联。

后续活动只有在启动之后、同一 session/turn/step、原生序号更大且未被后续重试调度截断时才能关联。多个候选关系不能唯一确认时留空并解释。先前 attempt 不能算作重试后的活动。

诊断用语：`scheduled`（已调度，未观察到启动）、`started`（已启动，未观察到后续模型活动）、`activity_observed`（已观察到后续模型活动）、`incomplete`（关键证据缺失或歧义）。`activity=attempt` 和 `message` 分开展示。仅允许报告观察事实，禁止出现“任务已恢复/重试成功”的自动结论。

实现为 `src/retry-diagnostics.ts`，提供 `createRetryIndex()`、`feedRetryEvent(index,event)`、`queryRetries(index,{at?,limit?,session?})`，由 projector 的 Agg 持有并在全量/增量路径共同喂入。返回 `{total,records}`，按最新证据倒序，limit 只截记录而非参与关联的事件。

记录固定为：`{id,session,agent,turn?,step?,retryId?,retry?,maxRetries?,provider?,mode?,policyKey?,delayMs?,failure?,status,issues:string[],scheduled?:Evidence,started?:Evidence,activity?:Evidence & {activity:'attempt'|'message'}}`。`Evidence={seq,t,sourceSeq?,type}`；seq 用于 UI 定位，sourceSeq 用于复核原生日志。`at` 是当前逻辑时刻，禁止暴露其后的启动、活动或错误信息。

## API 与交互

`GET /api/retries?at=<ms>&limit=<1..500>&session=<id>` 返回上述记录和 `{coverage:'full'|'tail',loading:boolean,notice:string}`。默认 at 为完整时长，limit=100；非法参数返回 400。会话切换、异步加载、尾部读取必须遵守现有 file/full 路由。加载中等真实索引就绪后回答，不能用空索引伪称没有重试。

检查器新增“重试”页签。列表主标题使用可扫读的重试次数与 provider，长 retryId 放入详情；用户能搜索 retryId、次数、provider、failure、状态和会话上下文，看到等待时间、错误与明确阶段。详情以有字段名的形式呈现 session/agent/turn/step/retryId，并分别标明 Blackbox 序号、时间和 DSH 源序号，提供调度、启动、后续活动跳转。“查看原始事件”按钮打开该证据对应的事件 JSON。默认显示当前时间已观察到的证据；跟随新增、切换会话、回放、明暗主题、窄屏、键盘交互均可用。非 DSH 或无数据明确显示“当前已捕获记录中没有 DSH 重试证据”。尾部读取始终提示范围受限。

## 兼容与约束

- Node.js >=22.19；不增加运行时依赖。
- 核心 npm 名为 agent-blackbox-core；独立插件为 dsh-agent-blackbox；本批不改版本、不推送、不发版。
- 原生日志只读；不保存会话正文、工具参数、原始路径或凭据到验收产物；验收只存聚合计数与合成 fixture 截图。
- 新事件须保留到 DSH 子会话合并；事件/首屏缓存版本一起失效，避免旧缓存吞事件。
- 现有工具结果、失败导航、统计、主题、实时索引和其他 runtime 不退化。

## 验收门槛

1. 合成日志覆盖精确配对、缺字段、缺开始/调度、重复 ID、重复阶段、跨会话/turn/step 隔离、同时间戳、乱序/倒退、后续 attempt/message、截断、下一轮 retry、实时追加；全量与增量诊断一致。
2. API 经真实本地 HTTP 验证参数、file 切换、partial 提示和回放不泄漏未来；界面经浏览器验证列表、详情、跳转、搜索、空态、主题与窄屏。
2a. 重试列表标题可直接区分次数/provider；详情中的上下文字段和双序号均有明确名称；搜索可按次数、状态和上下文命中；原始事件按钮文案准确说明其打开内容。
3. 本机真实 DSH 会话只读回归：独立解析源记录核对调度/启动数量与配对、活动归属、父子会话隔离、源序号，零错误确定关联。所有差异解释或修复；不得以测试通过代替真实验收。
4. `npm test`、`npm run typecheck`、`npm run build`、`npm run plugin:pack` 通过。验收记录列出命令、聚合结果、发现与修复、限制；README 中英文同步功能和用语。
5. 独立审查无未处理阻断问题，本地提交可审阅，持续目标在上述证据齐备后完成。
