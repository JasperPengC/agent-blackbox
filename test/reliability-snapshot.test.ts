import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyzeReliabilitySession, type ReliabilityReport } from '../src/reliability.ts'
import { compareReliabilitySnapshots, parseReliabilitySnapshot, toReliabilitySnapshot } from '../src/reliability-snapshot.ts'
import type { ReliabilitySnapshot, ReliabilitySnapshotPattern } from '../web/reliability-comparison.js'

const coverage = () => ({ discovered: 3, scanned: 3, skipped: 0, partial: 0, unscanned: 0, full: 3, tail: 0, rawEvents: 0, opaqueRawEvents: 0, truncatedEvents: 0, decoderIssues: 0, sourceIntegrityIssues: 0, warnings: [] })
const pattern = (id: number, occurrenceCount: number, sessionCount = 1): ReliabilitySnapshotPattern => ({
  fingerprint: `rp-${String(id).padStart(32, '0')}`, kind: 'tool_failure', runtime: 'claude-code',
  dimensions: { tool: 'bash' }, occurrenceCount, sessionCount, repeated: sessionCount >= 2,
})
const snapshot = (patterns: ReliabilitySnapshotPattern[] = []): ReliabilitySnapshot => ({ schemaVersion: 3, patterns, coverage: coverage() })

test('snapshot 丢弃来源证据，固定字段顺序并按 fingerprint 排序', () => {
  const a = toReliabilitySnapshot({ patterns: [
    { ...pattern(2, 2, 2), evidence: [{ runtime: 'claude-code', sessionId: 'SECRET_SESSION', file: '/private/SECRET_PATH', kind: 'tool.result', seq: 1 }] },
    { ...pattern(1, 1), evidence: [] },
  ], coverage: coverage() })
  const b = toReliabilitySnapshot({ patterns: [
    { ...pattern(1, 1), evidence: [] },
    { ...pattern(2, 2, 2), evidence: [{ runtime: 'claude-code', sessionId: 'OTHER_SESSION', file: '/other/MACHINE', kind: 'tool.result', seq: 99 }] },
  ], coverage: coverage() })
  assert.equal(JSON.stringify(a), JSON.stringify(b))
  assert.deepEqual(a.patterns.map((item) => item.fingerprint), [pattern(1, 1).fingerprint, pattern(2, 1).fingerprint])
  assert.equal(a.patterns[0]?.runtime, 'claude-code')
  assert.doesNotMatch(JSON.stringify(a), /SECRET|SESSION|MACHINE|evidence|file|seq/)
})

test('不同本机目录和 session ID 的相同事件生成逐字节一致 snapshot', () => {
  function report(file: string, sessionId: string): ReliabilityReport {
    return { coverage: coverage(), patterns: analyzeReliabilitySession({ runtime: 'claude-code', file, sessionId, partial: false, events: [
      { v: 1, seq: 0, t: 1234, run: 'secret-run', session: sessionId, agent: 'agent', kind: 'tool.result', data: { tool: 'bash', ok: false, error: 'SECRET_BODY' } },
    ] }) }
  }
  assert.equal(JSON.stringify(toReliabilitySnapshot(report('/machine-a/secret-a.jsonl', 'a'))), JSON.stringify(toReliabilitySnapshot(report('/machine-b/secret-b.jsonl', 'b'))))
})

test('snapshot 仅保留显式 label allowlist，任意合法拼写秘密降为 other', () => {
  const report = { patterns: [{ ...pattern(1, 1), dimensions: { tool: 'secret-tool-token', provider: 'secret-provider-token', failureCode: 'SECRET_TOKEN' }, evidence: [] }], coverage: coverage() } as ReliabilityReport
  const actual = toReliabilitySnapshot(report)
  assert.deepEqual(actual.patterns[0]?.dimensions, { tool: 'other', provider: 'other', failureCode: 'other' })
  assert.doesNotMatch(JSON.stringify(actual), /secret|SECRET/)
})

test('compare 全连接并稳定分类新增、增长、减少、不变、未观察到', () => {
  const before = snapshot([pattern(5, 1), pattern(4, 2), pattern(3, 3, 2), pattern(2, 1)])
  const after = snapshot([pattern(4, 2), pattern(3, 1), pattern(2, 2, 2), pattern(1, 1)])
  const result = compareReliabilitySnapshots(before, after, { sameSessionSet: true })
  assert.equal(result.comparable, true)
  assert.deepEqual(result.warnings, [])
  assert.deepEqual(result.patterns.map((item) => [item.change, item.beforeCount, item.afterCount, item.delta]), [
    ['new', 0, 1, 1], ['increased', 1, 2, 1], ['decreased', 3, 1, -2], ['unchanged', 2, 2, 0], ['not_observed', 1, 0, -1],
  ])
  assert.deepEqual(result.summary, { new: 1, increased: 1, decreased: 1, unchanged: 1, not_observed: 1 })
  assert.equal(result.patterns[2]?.sessionDelta, -1)
  assert.equal(JSON.stringify(before), JSON.stringify(snapshot([pattern(5, 1), pattern(4, 2), pattern(3, 3, 2), pattern(2, 1)])), '比较不修改输入')
  const unchanged = compareReliabilitySnapshots(before, before, { sameSessionSet: true })
  assert.ok(unchanged.patterns.every((item) => item.change === 'unchanged' && item.delta === 0))
})

test('相同 session 集合确认与 coverage completeness 分开判断', () => {
  const differentPatterns = snapshot([pattern(3, 3, 2)])
  const noConfirmation = compareReliabilitySnapshots(snapshot([pattern(2, 2, 2)]), differentPatterns)
  assert.equal(noConfirmation.comparable, false)
  assert.ok(noConfirmation.warnings.includes('session_set_unverified'))
  assert.equal(noConfirmation.summary.not_observed, 1)
  assert.equal(noConfirmation.summary.new, 1)
  assert.equal(compareReliabilitySnapshots(snapshot([pattern(2, 2, 2)]), differentPatterns, { sameSessionSet: true }).comparable, true)
})

test('coverage 必须完整且全部相等；opaque raw、截断和 decoder 问题不可比', () => {
  for (const key of ['opaqueRawEvents', 'truncatedEvents', 'decoderIssues', 'sourceIntegrityIssues'] as const) {
    const incomplete = snapshot([pattern(1, 1)])
    incomplete.coverage[key] = 1
    assert.equal(compareReliabilitySnapshots(incomplete, incomplete, { sameSessionSet: true }).comparable, false, key)
  }
  const knownRaw = snapshot([pattern(1, 1)])
  knownRaw.coverage.rawEvents = 5
  assert.equal(compareReliabilitySnapshots(knownRaw, knownRaw, { sameSessionSet: true }).comparable, true)
  const invalidOpaqueTotal = snapshot()
  invalidOpaqueTotal.coverage.opaqueRawEvents = 1
  assert.throws(() => parseReliabilitySnapshot(invalidOpaqueTotal))
  const partial = snapshot()
  Object.assign(partial.coverage, { partial: 1, tail: 1, full: 2, warnings: ['partial_tail_unread_head'] })
  assert.equal(compareReliabilitySnapshots(partial, partial, { sameSessionSet: true }).comparable, false)
  const skipped = snapshot()
  Object.assign(skipped.coverage, { scanned: 2, full: 2, skipped: 1 })
  assert.equal(compareReliabilitySnapshots(snapshot(), skipped, { sameSessionSet: true }).comparable, false)
  const moreSources = snapshot()
  Object.assign(moreSources.coverage, { discovered: 4, scanned: 4, full: 4 })
  assert.equal(compareReliabilitySnapshots(snapshot(), moreSources, { sameSessionSet: true }).comparable, false)
  const unscanned = snapshot()
  Object.assign(unscanned.coverage, { scanned: 2, full: 2, unscanned: 1 })
  assert.equal(compareReliabilitySnapshots(unscanned, unscanned, { sameSessionSet: true }).comparable, false)
})

test('snapshot parser 严格拒绝未知字段、秘密 label、异常 count 与重复指纹', () => {
  const invalid: unknown[] = [
    { ...snapshot(), schemaVersion: 2 }, { ...snapshot(), file: '/private/SECRET' },
    { ...snapshot(), coverage: { ...coverage(), warnings: ['SECRET_WARNING'] } },
    { ...snapshot(), coverage: { ...coverage(), discovered: -1 } },
    { ...snapshot(), coverage: { ...coverage(), opaqueRawEvents: 1 } },
    snapshot([{ ...pattern(1, 1), occurrenceCount: 1.5 }]), snapshot([{ ...pattern(1, 1), occurrenceCount: -1 }]),
    snapshot([{ ...pattern(1, 1), sessionCount: 2 }]), snapshot([{ ...pattern(1, 1), repeated: true }]),
    snapshot([{ ...pattern(1, 1), runtime: 'SECRET_RUNTIME' } as unknown as ReliabilitySnapshotPattern]),
    snapshot([{ ...pattern(1, 1), dimensions: { tool: 'secret-token' } }]),
    snapshot([{ ...pattern(1, 1), dimensions: { secret: 'SECRET' } } as unknown as ReliabilitySnapshotPattern]),
    snapshot([{ ...pattern(1, 1), evidence: [] } as unknown as ReliabilitySnapshotPattern]),
    snapshot([pattern(1, 1), pattern(1, 2)]), snapshot([{ ...pattern(1, 1), fingerprint: 'SECRET' }]),
    { ...snapshot(), patterns: Array(1) }, { ...snapshot(), coverage: { ...coverage(), warnings: Array(1) } },
    { ...snapshot(), patterns: Array.from({ length: 10001 }, () => pattern(1, 1)) },
    null, [], 'SECRET',
  ]
  for (const value of invalid) assert.throws(() => parseReliabilitySnapshot(value), (error: unknown) => error instanceof Error && !/SECRET|private|secret-token/.test(error.message))
  assert.deepEqual(parseReliabilitySnapshot(snapshot([pattern(1, 1)])), snapshot([pattern(1, 1)]))
})

test('failureStatus 的 other sentinel 可无损导出并重读', () => {
  const actual = toReliabilitySnapshot({ patterns: [{ ...pattern(1, 1), dimensions: { failureStatus: 'other' }, evidence: [] }], coverage: coverage() })
  assert.deepEqual(actual.patterns[0]?.dimensions, { failureStatus: 'other' })
  assert.deepEqual(parseReliabilitySnapshot(actual).patterns[0]?.dimensions, { failureStatus: 'other' })
})

test('无效 schema 与同指纹不同结构的比较均明确不可比', () => {
  const malformed = compareReliabilitySnapshots(snapshot(), { ...snapshot(), schemaVersion: 1 })
  assert.equal(malformed.comparable, false)
  assert.ok(malformed.warnings.length > 0)
  const identityMismatch = compareReliabilitySnapshots(snapshot([pattern(1, 1)]), snapshot([{ ...pattern(1, 1), runtime: 'codex' }]))
  assert.equal(identityMismatch.comparable, false)
})
