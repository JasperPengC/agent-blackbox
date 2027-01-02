# 变更日志

本项目的重要变更都记录在这里。

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

[English](CHANGELOG.en.md) · 中文

## [Unreleased]

## [0.4.0] - 2027-01-02

### 新增

- 仪表盘左右面板与底部时间线支持拖动分隔条调整尺寸；窄屏抽屉可拖左边缘调宽，手机宽度下顶部指标栏可拖底边调高。常驻把手和更宽的拖动热区让入口更容易发现；键盘可微调或恢复默认，尺寸偏好保存在本机，并受当前窗口尺寸约束；中间主区自动填满剩余空间。

### 修复

- Codex 工具返回没有退出码时显示为“已返回（成败未记录）”，不再用问号或醒目的“成功 0”让记录看起来像解析失败；普通 JSON 输出正文不再被误当成退出码元数据。
- 返回但成败未记录的调用继续按工具类别着色；只有明确失败使用红色，状态文案仍标明结果未记录。
- 工具计数分别说明返回状态与仍等待的调用；诊断文案区分超长记录、未计量行数和实际解析问题。
- Agent 卡片不再把思考旁白当作进度，也不重复显示工具名或 Markdown 标记。
- 选择“读取完整会话”后，完整读取参数会继续传到事件、工具、重试与会话列表请求；原生解码失败会显示具体错误，并提供显式重试。

## [0.3.0] - 2027-01-01

### 新增

- DSH 重试诊断页签展示 scheduled、started 与后续 assistant activity，保留重试上下文并按当前回放位置过滤未来证据。
- 可靠性页聚合跨会话工具失败、未知结果和 DSH 重试问题，并提供精确事件回链与覆盖说明。
- `blackbox case capture/verify` 保存严格脱敏、权限 0600 的结构分类回归用例；离线复验不运行 agent。
- `blackbox reliability snapshot/compare` 导出 schema v3 匿名快照，分别报告 raw、opaque raw 与 DSH 源完整性；比较前需确认同一会话集合，coverage 不可比时回归门禁阻断。
- schema v1/v2 快照会被当前比较器拒绝；跨版本验收必须先明确审计旧版 raw coverage，不能静默把旧快照当成 v3。
- DSH retry-start 后明确标记的内部遥测不再阻断“截至当前记录未观察到活动”的暂时观察；未知 raw、截断与解码问题仍阻断。真实正例缺失时，验收记录明确区分真实覆盖和固定回归用例。
- DSH 适配器只对已验证 schema 的 compaction summary 模型调用和 tool-registry `developer/message` append 元数据做无正文投影；replace、source refs、未知字段和结构不符的事件仍保留为 opaque raw，coverage 不完整时比较继续阻断。
- DSH `model/selection` 仅在官方 schema 严格校验后投影为脱敏路由选择标记，保留原生 seq、不复制 provider/model 值，也不作为模型请求或重试后的 agent activity；畸形及未知结构仍保留为 opaque raw。
- DSH approval 与 image-offload 仅在稳定完整源上通过配对和有序 surface 引用校验后投影；已废弃的 team roster/mailbox 记录只保留脱敏 type 与原生 seq，不保留正文，也不推断 queued/delivered 配对。新增严格 marker 投影覆盖 `compaction/prune`、`goal/change`、`subagent/descriptor` 与 `team/task`：闭合 schema 校验嵌套字段，任何同 type 错形状行都会让整类保留 raw；prune 还需匹配当前 surface span，并由紧邻的 replace 及 `sourceEventSeqs` 引用该 span。输出只留 type 与 seq，不泄漏敏感 payload。未知结构仍计入 opaque coverage，真实生产 retry-positive 样本仍缺，不能由受控正例替代。
- DSH zstd coverage 会检测首帧前/尾帧后的游离字节、未完成帧及文件在扫描期间变化；不完整或不稳定的全量源会阻止 snapshot comparison。
- DSH 专项可靠性扫描在后台 worker 中全量读取会话以完成 coverage 检查；普通会话浏览仍保留大文件尾读，未能稳定读到 EOF 的源继续阻断完整 coverage。
- 页面支持下载脱敏用例、匿名快照与浏览器本地前后比较。
- 面板布局按视口宽度调整左栏；窄屏将事件检查器收为抽屉，并重排可靠性与重试卡片，避免主面板横向溢出。左右栏与时间线可调整尺寸。
- DSH 会话切换器改为分页读取完整会话列表，避免较早的重试会话被全局 300 条上限隐藏；插件清单采用开放的 `engines.dsh: >=0.2.0-rc.2` 下限和 optional `peerDependencies: *`，由宿主提供 DSH runtime，避免 npm 安装解析 prerelease-only peer。宿主安装门槛与逐版本验收证据分开记录。桌面 DSH NEXT `0.3.0-rc.3`、官方 RC2 与 alpha `0.4.1-alpha.2` Web profile 的验收范围见插件 README；alpha 桌面实例未单独验收，详情见插件 README。开放范围不代表未来版本均已通过。生产日志仍没有真实 retry-positive 样本。
- DSH 宿主切换明暗主题时，即使主题提示已显示也立即更新提示文案。
- 修复实时数据或快照索引补齐后工具瀑布仍被隐藏的问题；窄屏保留会话对比入口，并可展开 Token、阻塞归因和会话构成分析。扩大底部回放区以显示完整时间轴。

## [0.2.1] - 2026-12-05

### 修复

- DSH 插件识别宿主的 `color-scheme` / `data-ds-*` 主题标记，默认跟随宿主，
  切换后立即更新界面和画布；透明背景不再被当作深色。
- 嵌入页的临时主题和 URL 主题不改写独立页面偏好，已保存的手动主题不再锁定插件。

### 发布

- 核心首次以 `agent-blackbox-core` 发布到 npm，CLI 仍为 `blackbox`。
  npm 上的 `agent-blackbox` 为其他维护者的独立项目。

## [0.2.0] - 2026-12-05

安装包见 [GitHub Release](https://github.com/JasperPengC/agent-blackbox/releases/tag/v0.2.0)。验证命令、真实结果与合成截图见
[本地验收记录](docs/releases/v0.2.0-acceptance.md)。本仓库的 DSH 插件开发副本保持
`private: true`、版本 `0.1.1`，不随核心升版。

### 新增

- 工具返回明确成功 / 失败 / 未知三态，以及尚未返回调用的等待计数；CLI、回放 KPI、
  工具瀑布和总览使用相同语义。成功率只计算明确成功与失败的返回。
- `/api/meta` 增加 `coverage: full | tail` 和解析 `diagnostics`：丢弃行、降级保留为 raw
  的行、raw 事件、原始内容截断，最多展示前 20 条文件行号与问题。实时追加累计诊断，
  worker、磁盘缓存与首屏快照传递相同信息；切换会话清空旧诊断。
- 底栏与详情抽屉增加可用键盘访问的首次 / 上一个 / 下一个失败导航，按 `seq` 定位
  `error` 与明确 `ok:false` 的工具返回，同时间戳逐一定位，暂停播放并打开详情，首尾不循环。
- `GET /api/failures?direction=first|next|previous` 返回 `{ count, index, event }`；前后导航
  要求安全非负整数 `seq`，非法参数返回 400，无目标返回 `index: null, event: null`。
  接受 `file` / `full=1` 参数，避免客户端下载全部事件 payload。

### 修复

- Codex 使用明确的结构化错误、退出码与标准执行结果头识别结果；缺少或错类型的
  `ok` 为未知，普通输出中的 `error` 不构成失败。保持输出文本，明确错误优先。
- 任一对比会话缺价时，缺价侧、成本差额与百分比显示未知，API `deltas.cost` 为 `null`；
  已定价的真实零成本保持有效。统计语义变更使旧缓存失效。
- NDJSON 增量解析延后未完成的半行，重复读取不重复计数；查询 `seq` 按文件接纳顺序
  从 0 连续分配安全整数，极大、倒退或稀疏的源序号不会消耗查询空间或丢失后续事件。
  重编号时可选 `sourceSeq` 保留源序号，无有效源序号的降级行使用 `sourceSeq: null`。
- 工具统计与跨度按 `session` / `call` 配对，跨会话复用 ID 不再串错成功、失败或未知结果。
  跨度保留 `session`，重复返回不改写已结束跨度；报告等待与投影开放调用一致，旧缓存失效。
- 暂停且不跟随后，实时变化仍重新投影当前时刻，保留播放头、播放状态与已选失败详情；
  原生重建继续清除旧失败游标及详情。
- 打开或切换会话后事件列表等待切换标签才出现的问题；切换会话重新默认跟随最新。
- 焦点播放接近会话末尾出现 `跳过 Infinity:NaN:NaN` 的问题。
- 修复失败详情关闭后的焦点恢复：异步导航前保留真实入口，抽屉连续导航保持外部入口。
- 调深亮色选中事件时间与跟随按钮文字，详情 JSON 使用主题文本色；对比度审计覆盖
  诊断、详情与可用失败按钮，并正确覆盖 URL 中已有的主题参数。
  安装包冒烟增加失败导航模块与 API 检查。

### 兼容性与限制

- 事件 envelope 保持 schema v1，实际为 17 种事件，新增字段为兼容扩展。
- 原生适配器未计量丢弃 / 降级行，两个计数为 `null`；“完整文件 / 尾部窗口”仅说明
  文件字节读取范围，不表示所有上游信息都已保留。截断 raw 内容有明确标记。
- 原生会话超过 24 MB 默认读尾部 8 MB，可通过“加载全部”或 `full=1` 请求完整文件。
  文件变化后重新解码所选读取范围并重建索引，刷新会关闭旧详情；原地重写若摘要
  不变，需手动刷新页面。其余已有 runtime 与插件限制继续适用。

## [0.1.0] - 2026-10-25

首个公开版本。

### 新增

- 事件溯源式会话模型：17 种事件、带检查点的索引，seek 耗时与会话事件总数无关。
- 适配器：DeepSeek Harness（`.zstd`）、Claude Code、Codex、ACP 与录制 NDJSON；
  从各 runtime 的标准本地目录自动发现会话。
- 回放仪表盘：时间轴缩放/框选、0.25×–8× 播放、焦点跟随（跳过空闲并追踪当前工具/
  事件/agent）、工具瀑布、带搜索与类型筛选的事件检查器。
- 多会话总览：成本排行、按 runtime/项目分组、token 与工具统计；两个会话对比，
  展示指标差值与工具构成。
- 多 agent 时间线：DSH 子 agent 会话合并进父时间线，拥有独立 lane、工具与 token 统计。
- DSH 插件：侧栏入口与主区整屏面板，复用与独立 UI 相同的 API 与渲染器。
- 深色 / 浅色 / 自动主题；键盘优先操作；一次性首访引导与快捷键面板。
- 事件解码与首屏快照的磁盘缓存；大会话使用 worker 线程解码。
- CLI：`record`、`ingest`、`ui`、`overview`、`sessions`、`live`、`stats`、`replay`、
  `demo`、`adapters`、`cache`。
- 测试覆盖投影器、适配器、缓存、插件宿主与客户端；CI 运行测试、类型检查、
  WCAG 2.1 AA 对比度审计与发布包冒烟。

### 已知限制

- 暂不支持 OpenCode / Pi 会话格式。
- 超过 24 MB 的会话只加载尾部 8 MB 窗口；窗口之外的子 agent 目录不会合并。
- Claude Code 的 sidechain 事件暂未聚合为独立 agent lane。
- 成本估算依赖本地价格表；未知模型不计入成本合计，并在界面中标注。
