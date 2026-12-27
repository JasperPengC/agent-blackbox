# 本地证据到回归闭环验收

验收日期：2026-12-27（Asia/Shanghai）
分支：`feat/evidence-regression-loop`
候选范围：仅本地验收；`package.json` 仍为现有 `0.2.1`，尚未指定下一发版版本号；本轮不创建 tag、不推送、不发布。
产品扫描支持本机 DSH / Claude Code / Codex；本轮独立真实日志 oracle 仅覆盖 DSH，三种 runtime 的合成适配器/API 测试通过。真实日志只读；记录不含会话路径、会话 ID、正文、secret marker 或可还原 transcript 的样本。

## 验收门槛与结果

| 门槛 | 结果 | 证据 |
|---|---|---|
| Spec / plan | 部分 | spec 已纳入隔离 DSH-runtime 受控 provider 的验收边界；plan 已记录修复前版本对照和 live DSH UI 两个待完成项，不能标为全闭环。 |
| 重复问题发现 | 通过（独立 live oracle 限定 DSH） | 独立 live oracle 只核对 DSH：99 个会话中 98 full、1 tail；coverage 明确报告 raw 6,915、truncated 40 与不完整 tail。 |
| DSH 工具失败分类 oracle | 通过 | 98 个完整会话中，独立读源 `tool/result` 得到 359 条明确失败，Blackbox 分类同为 359 条；总数、原生 source seq、session owner 三种差异均为 0。 |
| DSH retry 状态 oracle | 通过（仅说明现有样本） | 独立从原始 retry/activity 行检查 201 个可比候选；oracle 预期 `retry_started_no_activity` 命中 0，产品命中 0，差异 0。incomplete evidence 的 source seq/owner 差异也为 0。201 是检查数，不是命中数；真实日志没有目标正例。此项不作为父子合并后的完整 record key/status 结论。 |
| DSH 父子合并 oracle | 通过 | 9 个含重试的父会话共 1,573 条合并记录、4,717 个 phase/activity evidence；parent 和 catalog 指向且实际被合并的 child raw rows 均纳入。完整 `(run, session, retryId, turn, step, retry)` key、status、各阶段 evidence multiset 差异均为 0，缺失/重复/错误 owner/runtime/type/source seq 均为 0。合成测试覆盖 key/status/phase/seq/runtime/owner/run 变异。 |
| 脱敏 case | 通过 | 真实 DSH 结构事件中选取 1 条工具失败与 1 条 retry evidence；两份导出均不含来源路径/session ID，固定字节重复导出一致，权限 0600，并通过真实 CLI 在新位置离线 verify。 |
| retry 目标边界修复前后对照 | 通过（合成正例；真实正例未观察） | 固定事件序列为 scheduled → started → allowlisted `dsh-internal` raw → EOF。独立 fixture oracle 预期 1 次：修复前 `e001da8` 为 0，修复后 `986bf39` 为 1。真实 DSH 日志没有正例；该跨版本结果证明规则差异，不证明真实会话中已观察到修复收益。 |
| 隔离 DSH-runtime retry 样本 | 通过（修复前/候选/独立 oracle） | 使用本机安装的 DSH runtime、临时 profile/session 与 loopback-only provider；stub 首次返回可重试 503，第二次请求保持 pending。DSH 自己写出的同一份 JSONL 快照包含 1 次 schedule、1 次 started、started 后 0 次 assistant activity；`e001da8` 修复前命中 0，候选命中 1，独立 oracle 预期 1。共 2 次 loopback 请求，被拦截的非 loopback 网络操作为 0。未读取 provider 凭据、未改用户配置、未发外网请求；原始临时日志不纳入仓库。该受控样本不冒充真实 provider 或既有用户会话。 |
| snapshot 跨版本回归比较 | 通过（完整 cohort 可比；全量严格阻断） | 以 `e001da8` schema v1 为 baseline、`986bf39` 的 analyzer/comparator 源码为 candidate（当前工作树只在验收脚本与文档上追加改动）。15 个 full 会话两版发现相同文件集，raw 均为 271；用 baseline 自身 decoder 重读后 opaque=0，验收专用投影后 comparator comparable=true、warnings=[]，4 个 tool-failure fingerprint 的 24 次观察均 unchanged；目标 pattern 两版都为 0。原始 v1 直接输入当前 comparator 会得到 `invalid_before_snapshot`。全量 99 会话的 9 个 tool-failure fingerprint、361 次观察均 unchanged；但 opaque raw 1,266、truncated 40、tail 1 使 comparator 以 `coverage_incomplete` 阻断。全量模式差异仅作诊断。 |
| 本地 API 与插件挂载路径 | 通过 | API 参数、worker refresh、缓存清理、source allowlist、`/blackbox/api/case` 下载及固定错误响应自动测试通过。 |
| DSH 前缀可靠性路由 | 通过（当前源码自动测试） | `test/plugin.test.ts` 覆盖 `/blackbox/reliability`、宿主剥前缀后的 `/reliability`、可靠性页面脚本依赖与 `/blackbox/api/reliability` fixture 扫描。 |
| 当前运行中的 DSH UI | 部分通过（DSH NEXT 现场） | `dsh-app://app/blackbox/reliability` 实际打开并完成扫描：页面显示发现/扫描 484 个会话、未读取 0、tail 11，并展示 raw、截断与 coverage 限制。展开工具失败证据后，“打开原事件”成功进入对应真实 DSH `.zstd` 会话和事件序号。当前打开的会话没有 retry 事件，重试页签显示空态符合预期。另确认本机 DSH 有含 retry 调度的真实会话，但 Blackbox 会话切换器搜不到它，故真实 UI 的 retry 正例卡片尚未验收。页面显示跟随宿主（当前深色）；本轮未在 DSH 宿主内切换主题或改窗口尺寸。 |
| 浏览器界面 | 通过（本机 Chrome 自动化验收） | 有头/无头浏览器均不改扩展设置；本轮用本机 Chrome 自动化实例分别检查 1280×900 与 390×844。可靠性页实际扫描本机 DSH/Claude Code/Codex 记录并显示 coverage；另用受控完整 coverage report 与 schema v2 快照，通过 Playwright `setInputFiles` 验证未确认时提示先确认、确认后可比较、替换快照会重置确认；选择快照后没有新增网络请求，390px 下 document/body 宽均为 390px、无横向溢出，页面未捕获到未处理异常。该交互测试使用网页 file input 自动注入文件，没有打开操作系统原生文件选择器；本机 Chrome 扩展的文件访问设置未修改。 |

## 自动验证

最近一次完整门禁：

- `npm test` — 264/264 通过（包含插件可靠性前缀路由新增覆盖）。
- `npm run typecheck` — 通过。
- `npm run build` — 通过。
- `npm run verify:pack` — 通过：从空项目安装 npm tarball，验证 CLI 和本地 API。
- `npm run plugin:pack` — 通过：生成独立 DSH 插件本地包，payload 715 KB。
- `node scripts/accept-evidence-regression-cross-version.ts` — 通过：固定 cohort 跨版本扫描、旧版 raw 审计、schema mismatch 与 incomplete coverage 门禁均符合预期。
- `node scripts/accept-evidence-regression.ts` — 通过：真实 DSH retry oracle 检查 201 个候选，预期正例 0、产品正例 0、差异 0；全量快照因 coverage 不完整保持不可比。
- `node scripts/accept-dsh-controlled-retry.mjs` — 通过：同一份 DSH 原生日志修复前 `0`、候选 `1`、独立 oracle `1`；2 次 loopback 请求，被拦截的非 loopback 网络操作数 `0`。
- 跨版本脚本中的固定边界对照 — 通过：独立 fixture oracle 预期 1，修复前 0、修复后 1。
- `git diff --check` — 通过。

独立 oracle 与脱敏导出入口：`scripts/accept-evidence-regression.ts`。脚本仅输出匿名 metrics；临时 case/snapshot 文件写入用户私有临时目录并设为 `0600`。真实 case 复制到新的临时目录后再由 CLI verify。

## 已知覆盖边界

真实日志中一个 DSH 会话超过完整读取阈值；40 个事件被截断；6,915 条 raw 中，1,266 条 opaque/未识别，5,649 条是 adapter 明确标记的内部遥测。全量 snapshot 比较因此保守阻断。15 个完整会话子集已做真实跨版本比较且未见工具失败回归，但这批会话没有 retry-started-without-activity 模式；目标 retry 修复仍没有真实 DSH 命中样本。“没有被记录到”不能被当成“没有问题”。

生产 DSH 会话只读扫描仍无目标正例；这与隔离 runtime 样本分开报告。安全复现路径使用本机 DSH runtime 和只监听 loopback 的受控 provider，由 DSH 自己持久化 retry 事件，因此没有真实 provider 账单或用户会话中断。同一原生日志在修复前命中 0、candidate 与独立 oracle 命中 1，证明这条受控 DSH 持久化路径上的版本差异；不代表生产 provider 或历史用户会话已出现该模式。固定 fixture 对照、生产真实日志 oracle 与 coverage 阻断仍分别保留。DSH NEXT 现场已验证可靠性路由、扫描 coverage 与原事件跳转；真实 retry 会话无法从 Blackbox 会话切换器选入，因此真实 UI retry 正例卡片仍未验证。宿主内主题切换和窄窗口也未实测；Chrome 自动化结果不替代这两项 DSH 宿主验收。

浏览器调试面板未列入无错误结论。窄屏布局已在本机 Chrome 自动化实例按 390×844 viewport 实测，并由资源测试锁定关键断点；验收结论不包含 DevTools console-clean。
