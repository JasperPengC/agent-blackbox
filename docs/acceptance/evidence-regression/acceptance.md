# 本地证据到回归闭环验收

验收日期：2026-12-27（Asia/Shanghai）
分支：`feat/evidence-regression-loop`
产品扫描支持本机 DSH / Claude Code / Codex；本轮独立真实日志 oracle 仅覆盖 DSH，三种 runtime 的合成适配器/API 测试通过。真实日志只读；记录不含会话路径、会话 ID、正文、secret marker 或可还原 transcript 的样本。

## 验收门槛与结果

| 门槛 | 结果 | 证据 |
|---|---|---|
| Spec / plan | 通过 | 三份 spec 与对应 plan 分别覆盖跨会话发现、脱敏 case、snapshot compare；计划复选框与本记录同步。 |
| 重复问题发现 | 通过（独立 live oracle 限定 DSH） | 独立 live oracle 只核对 DSH：99 个会话中 98 full、1 tail；coverage 明确报告 raw 6,915、truncated 40 与不完整 tail。 |
| DSH 工具失败分类 oracle | 通过 | 98 个完整会话中，独立读源 `tool/result` 得到 359 条明确失败，Blackbox 分类同为 359 条；总数、原生 source seq、session owner 三种差异均为 0。 |
| DSH retry 状态 oracle | 通过（限 incomplete/no-activity） | 独立从原始 retry/activity 行核对 incomplete evidence 的 source seq 与 owner，以及可比 no-activity evidence 的 source seq 与 owner；不完整状态和 201 个可比无活动候选差异均为 0。此项不作为父子合并后的完整 record key/status 结论。 |
| DSH 父子合并 oracle | 通过 | 9 个含重试的父会话共 1,573 条合并记录、4,717 个 phase/activity evidence；parent 和 catalog 指向且实际被合并的 child raw rows 均纳入。完整 `(run, session, retryId, turn, step, retry)` key、status、各阶段 evidence multiset 差异均为 0，缺失/重复/错误 owner/runtime/type/source seq 均为 0。合成测试覆盖 key/status/phase/seq/runtime/owner/run 变异。 |
| 脱敏 case | 通过 | 真实 DSH 结构事件中选取 1 条工具失败与 1 条 retry evidence；两份导出均不含来源路径/session ID，固定字节重复导出一致，权限 0600，并通过真实 CLI 在新位置离线 verify。 |
| retry 关联边界 | 通过 | 合成用例覆盖完整 retry、缺 phase、重复 phase、无 activity 与不完整证据；仅按完整关联键聚合，不从相邻正文补齐。`web/deepseek-search-llm-request`、`session/title-llm-request` 等明确标记的内部遥测不算 agent activity；未知 raw 或诊断缺口仍阻断暂时观察。 |
| snapshot 跨版本回归比较 | 通过（模式无变化；目标模式无真实样本） | 以 `e001da8` schema v1 为 baseline、`986bf39` schema v2 为 candidate。15 个 full 会话两版发现相同文件集，raw 均为 271；用 baseline 自身 decoder 重读后 opaque=0，验收专用投影后 comparator comparable=true、warnings=[]，4 个 tool-failure fingerprint 的 24 次观察均 unchanged。原始 v1 直接输入当前 comparator 会得到 `invalid_before_snapshot`。全量 99 会话跨版本诊断中，9 个 tool-failure fingerprint、361 次观察均 unchanged；但 opaque raw 1,266、truncated 40、tail 1 使 comparison 以 `coverage_incomplete` 阻断。两组真实数据都没有 `retry_started_no_activity` pattern，因此真实日志未触发这次 retry 边界修复；该行为由合成测试与独立 DSH oracle 覆盖，不能据此宣称观察到真实修复收益。 |
| 本地 API 与插件挂载路径 | 通过 | API 参数、worker refresh、缓存清理、source allowlist、`/blackbox/api/case` 下载及固定错误响应自动测试通过。 |
| 浏览器界面 | 通过（本机 Chrome 自动化验收） | 有头/无头浏览器均不改扩展设置；本轮用本机 Chrome 自动化实例分别检查 1280×900 与 390×844。可靠性页实际扫描本机 DSH/Claude Code/Codex 记录并显示 coverage；另用受控完整 coverage report 与 schema v2 快照，通过 Playwright `setInputFiles` 验证未确认时提示先确认、确认后可比较、替换快照会重置确认；选择快照后没有新增网络请求，390px 下 document/body 宽均为 390px、无横向溢出，页面未捕获到未处理异常。该交互测试使用网页 file input 自动注入文件，没有打开操作系统原生文件选择器；本机 Chrome 扩展的文件访问设置未修改。 |

## 自动验证

最近一次完整门禁：

- `npm test` — 263/263 通过。
- `npm run typecheck` — 通过。
- `npm run build` — 通过。
- `npm run verify:pack` — 通过：从空项目安装 npm tarball，验证 CLI 和本地 API。
- `npm run plugin:pack` — 通过：生成独立 DSH 插件本地包，payload 715 KB。
- `node scripts/accept-evidence-regression-cross-version.ts` — 通过：固定 cohort 跨版本扫描、旧版 raw 审计、schema mismatch 与 incomplete coverage 门禁均符合预期。
- `git diff --check` — 通过。

独立 oracle 与脱敏导出入口：`scripts/accept-evidence-regression.ts`。脚本仅输出匿名 metrics；临时 case/snapshot 文件写入用户私有临时目录并设为 `0600`。真实 case 复制到新的临时目录后再由 CLI verify。

## 已知覆盖边界

真实日志中一个 DSH 会话超过完整读取阈值；40 个事件被截断；6,915 条 raw 中，1,266 条 opaque/未识别，5,649 条是 adapter 明确标记的内部遥测。全量 snapshot 比较因此保守阻断。15 个完整会话子集已做真实跨版本比较且未见工具失败回归，但这批会话没有 retry-started-without-activity 模式；目标 retry 修复仍没有真实 DSH 命中样本。“没有被记录到”不能被当成“没有问题”。

浏览器调试面板未列入无错误结论。窄屏布局已在本机 Chrome 自动化实例按 390×844 viewport 实测，并由资源测试锁定关键断点；验收结论不包含 DevTools console-clean。
