import { test } from 'node:test'
import assert from 'node:assert/strict'
import { coverageMessage, evidenceHref, filterPatterns, pageState, renderPattern, renderComparison } from '../web/reliability-view.js'

const pattern = (fingerprint: string, runtime: string, kind: string, sessionCount: number, occurrenceCount = 1) => ({
  fingerprint, runtime, kind, sessionCount, occurrenceCount, repeated: sessionCount >= 2,
  dimensions: { tool: '<bash&"' },
  evidence: [{ runtime, sessionId: 'session <one>', file: `/tmp/${fingerprint}&raw`, kind: 'tool.result', seq: 7 }],
})
test('可靠性 view model：重复模式优先，runtime/kind filter 一致', () => {
  const patterns = [
    pattern('z-single', 'codex', 'tool_failure', 1),
    pattern('b-repeat', 'dsh', 'retry_incomplete', 2),
    pattern('a-repeat', 'dsh', 'tool_failure', 3, 5),
  ]
  assert.deepEqual(filterPatterns(patterns).map((item) => item.fingerprint), ['a-repeat', 'b-repeat', 'z-single'])
  assert.deepEqual(filterPatterns(patterns, { runtime: 'dsh', kind: 'tool_failure', repeatedOnly: true }).map((item) => item.fingerprint), ['a-repeat'])
})

test('可靠性状态区分 loading、无会话、不可读、空模式与结果', () => {
  const coverage = { discovered: 3, scanned: 2, skipped: 1, partial: 1, unscanned: 0, rawEvents: 4, opaqueRawEvents: 1, truncatedEvents: 0, decoderIssues: 0 }
  assert.equal(pageState(undefined, true).kind, 'loading')
  const refreshing = pageState({ coverage, patterns: [] }, true)
  assert.equal(refreshing.kind, 'refreshing')
  assert.match(refreshing.title, /正在更新本机扫描/)
  assert.match(refreshing.detail, /上一份扫描结果/)
  assert.equal(pageState({ coverage: { ...coverage, discovered: 0 }, patterns: [] }, false).kind, 'no-sessions')
  assert.equal(pageState({ coverage: { ...coverage, scanned: 0 }, patterns: [] }, false).kind, 'unreadable')
  assert.equal(pageState({ coverage, patterns: [] }, false).kind, 'empty')
  assert.equal(pageState({ coverage, patterns: [pattern('p', 'dsh', 'tool_failure', 1)] }, false).kind, 'results')
  assert.match(coverageMessage(coverage), /未覆盖部分不能当作零问题/)
  assert.match(coverageMessage(coverage), /raw 事件 4（未识别 1）/)
  assert.match(coverageMessage({ ...coverage, sourceIntegrityIssues: 1 }), /源文件完整性异常 1/)
})

test('证据链接精确保留 seq；HTML 文本和 href 都转义', () => {
  const item = { runtime: 'dsh', sessionId: "<session>'", file: '/tmp/a&b.jsonl', kind: 'tool.result', seq: 9 }
  assert.equal(evidenceHref(item), './?file=%2Ftmp%2Fa%26b.jsonl&seq=9')
  const html = renderPattern({ ...pattern('x" onmouseover="bad', 'dsh', 'tool_failure', 2), evidence: [item] })
  assert.match(html, /&lt;bash&amp;&quot;/)
  assert.match(html, /&lt;session&gt;&#39;/)
  assert.match(html, /seq=9/)
  assert.match(html, /下载脱敏用例/)
  assert.match(html, /data-seq="9"/)
  assert.doesNotMatch(html, /onmouseover="bad/)
  assert.throws(() => evidenceHref({ ...item, seq: 1.5 }), /safe integer/)
})

test('返回但成败未记录的可靠性模式给出可理解说明', () => {
  const html = renderPattern(pattern('unknown', 'codex', 'tool_unknown', 1, 4))
  assert.match(html, /Codex · 工具返回但成败未记录/)
  assert.match(html, /返回事件已读到，但日志没有可识别的成功\/失败标记/)
  assert.match(html, /无法判断执行结果/)
})

test('比较结果将减少写成观察变化，coverage 不完整时明确不可比', () => {
  const comparison = { comparable: false, patterns: [{ runtime: 'dsh', kind: 'tool_failure', dimensions: { tool: '<bash>' }, beforeCount: 2, afterCount: 1, delta: -1, change: 'decreased' }] }
  const html = renderComparison(comparison as any)
  assert.match(html, /记录减少/)
  assert.match(html, /覆盖不完整或不一致/)
  assert.match(html, /&lt;bash&gt;/)
  assert.doesNotMatch(html, />已修复</)
})

test('比较不可用时分别说明会话集合未确认与 coverage 不兼容', () => {
  const unconfirmed = renderComparison({ comparable: false, warnings: ['session_set_unverified'], patterns: [] } as any)
  assert.match(unconfirmed, /请先确认两份快照来自同一批会话/)
  assert.doesNotMatch(unconfirmed, /覆盖不完整或不一致/)

  const incomplete = renderComparison({ comparable: false, warnings: ['coverage_incomplete'], patterns: [] } as any)
  assert.match(incomplete, /覆盖不完整或不一致/)
})
