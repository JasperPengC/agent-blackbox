# 脱敏可复现用例规格

日期：2026-12-26。它是“本地证据到回归闭环”的第二块，消费可靠性模式的单条 evidence，并输出可在其他目录本地复验的单文件 case bundle。

## 用户目标

从选中的失败、未知结果或 DSH 重试 evidence 保存最小、可重复的合成 case，用它锁定 Blackbox 对该 evidence 的分类行为。导出物不包含能还原原始会话的内容或路径；原始日志保持只读。

## 导出流程

用户从可靠性页选择一条 evidence，确认允许保留的结构字段后下载 `.blackbox-case.json`。CLI 等价入口：`blackbox case capture --file <session-file> --seq <blackbox-seq> --out <case.json>`。服务端只接受 `discoverAll()` 返回的已知 source file；CLI 输入文件须明确指定。不得静默写入默认目录或覆盖现有文件。

选择 `tool.result` 时只收录该结果和能按 call ID 唯一匹配的最近前置 `tool.call`（如果存在）。选择 DSH retry evidence 时收录该 retry record 的 scheduled、started、activity 证据。缺字段、缺配对或不支持事件时在 manifest 的 `limitations` 里给出固定枚举说明，不能用相邻正文补全。

## Bundle schema 与脱敏

顶层 schema v1：

```json
{
  "schemaVersion": 1,
  "caseId": "case-<stable digest>",
  "runtime": "dsh",
  "pattern": { "fingerprint": "<stable digest>", "kind": "tool_failure" },
  "events": [],
  "assertion": { "kind": "tool_failure", "occurrences": 1 },
  "limitations": [],
  "redactions": { "categories": { "content": 2, "identifiers": 1, "metadata": 0 } }
}
```

events 仅含 normalized envelope 和字段 allowlist。保留 event kind、相对时间、重新编号的 case seq、必要的 tool name/result boolean，或 DSH retry phase/provider/结构化 code/status/delay/activity 类型。全部 run/session/agent/call/retry ID 替换为固定 synthetic ID；DSH source seq 与 turn/step 使用 case-local 编号。移除绝对时间、原始 source seq、文件路径、project、session/run/user ID、message/prompt/think/output/summary、工具参数、failure message、credentials 和不在 allowlist 中的字段。

不复制原始 source row。caseId 由规范化 bundle 内容生成，同一输入每次导出结果字节一致；bundle 不包含 createdAt、随机值或机器相关路径。`redactions.categories` 仅报告固定类别与移除字段数，不保留值。最大 64 个 event、256 KiB；它们是 bundle parser 的 hostile-input 上限，单条工具结果或单个 retry group 正常远低于上限；若捕获扩展到完整 case window 且超过上限，必须停止并说明原因，不截断成看似完整的 case。

case 通过 `.blackbox-case.json` 单文件保存；写入使用新文件、`0600` 权限与原子 rename。浏览器下载通过本机 API 返回 bundle，不要求服务器写入用户目录。schema 校验严格拒绝未知 envelope 字段、超限事件和不合法的 event 值。

## 验证

`blackbox case verify <case.json>` 解析 bundle、重新运行对应 pattern classifier，并将 assertion 与唯一 pattern 的 kind、fingerprint 和 occurrence count 精确比较；同一 bundle 出现多个 pattern fingerprint 时验证失败。唯一例外是 `retry_started_no_activity` 的 `occurrences: 0`，它必须包含且只包含一组完整 retry，并由 classifier 确认为该 retry 已出现 activity，同时 fingerprint 必须与 bundle 事件摘要绑定。输出 JSON 可机读，匹配返回 0，不匹配或格式错误返回非零。verify 不运行 agent、脚本或 bundle 中的命令，不联网。

## 验收

- tool failure、tool unknown、retry complete/incomplete 各有 capture round-trip，能得到相同 pattern kind 与 assertion。
- secret-marker 放进每个被排除字段；写出后扫描 bundle、manifest、错误信息和命令输出都找不到 marker。
- 对同一输入重复导出逐字节相同；重命名/复制 case 到新目录后仍可 verify。
- 缺少匹配 call、retry phase、原始 evidence 和不支持事件分别返回明确 limitation 或错误。
- over-limit、schema injection、路径穿越、覆盖已存在文件被拒绝；权限为 0600。
- 真实 DSH 选一条 retry evidence 生成 case；本地 verify 成功且只提交合成 case，不复制真实 transcript。

## 非目标

不导出完整或截断 transcript，不提供“包含敏感内容”模式，不上传/分享 case，不启动 agent，不自动改写期待值，不承诺 case 能复现上游模型行为。它复验的是 Blackbox 对保存的结构化 evidence 的分类。
