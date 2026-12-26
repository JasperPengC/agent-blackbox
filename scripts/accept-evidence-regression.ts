/** 本机真实 DSH 只读验收：只输出匿名聚合，不保存 transcript 或 session refs。 */
import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createCaseBundle, parseCaseBundle, verifyCaseBundle } from '../src/case-bundle.ts'
import { readAllFrames } from '../src/live.ts'
import { analyzeReliabilitySession, scanReliability } from '../src/reliability.ts'
import { compareReliabilitySnapshots, toReliabilitySnapshot } from '../src/reliability-snapshot.ts'
import { decodeSessionWithDiagnostics, FULL_LOAD_LIMIT } from '../src/session-source.ts'
import { discoverAll } from '../src/sources.ts'
import { writePrivateFileExclusive } from '../src/safe-output.ts'

type JsonObject = Record<string, unknown>
type RawRetry = { type: 'llm/retry' | 'llm/retry-started'; seq?: number; data: JsonObject; index: number }

function object(value: unknown): JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonObject : {}
}

function safeSeq(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

/** 独立地从 DSH 原始行计算 retry 缺阶段与无活动信号，不调用生产 retry classifier。 */
function retryOracle(rows: JsonObject[], noActivityComparable: (sourceSeq: number) => boolean): { incomplete: number[]; noActivity: number[]; noActivityChecked: number[] } {
  const retries: RawRetry[] = []
  for (const [index, row] of rows.entries()) {
    if (row['type'] !== 'llm/retry' && row['type'] !== 'llm/retry-started') continue
    retries.push({
      type: row['type'],
      ...(safeSeq(row['seq']) === undefined ? {} : { seq: safeSeq(row['seq']) }),
      data: object(row['data']),
      index,
    })
  }
  const keyOf = (item: RawRetry): string | undefined => {
    const { retryId, retry, turn, step } = item.data
    if (typeof retryId !== 'string' || retryId.length === 0 || safeSeq(retry) === undefined || safeSeq(turn) === undefined || safeSeq(step) === undefined) return undefined
    return JSON.stringify([retryId, retry, turn, step])
  }
  const groups = new Map<string, RawRetry[]>()
  for (const item of retries) {
    const key = keyOf(item) ?? `isolated:${item.index}`
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  const incomplete: number[] = []
  const noActivity: number[] = []
  const noActivityChecked: number[] = []
  const schedulesByStep = new Map<string, number[]>()
  const activitiesByStep = new Map<string, number[]>()
  for (const item of retries) {
    const turn = safeSeq(item.data['turn'])
    const step = safeSeq(item.data['step'])
    const seq = item.seq
    if (turn === undefined || step === undefined || seq === undefined) continue
    const key = JSON.stringify([turn, step])
    if (item.type === 'llm/retry') {
      const list = schedulesByStep.get(key) ?? []
      list.push(seq)
      schedulesByStep.set(key, list)
    }
  }
  {
    for (const row of rows) {
      if (row['type'] !== 'assistant/attempt' && row['type'] !== 'assistant/message') continue
      const data = object(row['data'])
      const turn = safeSeq(data['turn'])
      const step = safeSeq(data['step'])
      const seq = safeSeq(row['seq'])
      if (turn === undefined || step === undefined || seq === undefined) continue
      const key = JSON.stringify([turn, step])
      const list = activitiesByStep.get(key) ?? []
      list.push(seq)
      activitiesByStep.set(key, list)
    }
  }
  for (const [key, list] of schedulesByStep) schedulesByStep.set(key, list.sort((a, b) => a - b))
  for (const [key, list] of activitiesByStep) activitiesByStep.set(key, list.sort((a, b) => a - b))

  for (const group of groups.values()) {
    const scheduled = group.filter((item) => item.type === 'llm/retry')
    const started = group.filter((item) => item.type === 'llm/retry-started')
    const firstScheduled = scheduled[0]
    const firstStarted = started[0]
    const anchor = firstStarted ?? firstScheduled
    if (!anchor) continue
    const requiredMetadataMissing = group.some((item) => keyOf(item) === undefined || item.seq === undefined)
    const badPair = scheduled.length > 1 || started.length > 1 || (!firstScheduled && Boolean(firstStarted)) ||
      Boolean(firstScheduled && firstStarted && (firstScheduled.seq === undefined || firstStarted.seq === undefined || firstScheduled.seq >= firstStarted.seq))
    if (requiredMetadataMissing || badPair) {
      if (anchor.seq !== undefined) incomplete.push(anchor.seq)
      continue
    }
    if (!firstScheduled || !firstStarted || firstScheduled.seq === undefined || firstStarted.seq === undefined) continue
    const startedSeq = firstStarted.seq
    if (!noActivityComparable(startedSeq)) continue
    noActivityChecked.push(startedSeq)
    const turn = safeSeq(firstStarted.data['turn'])!
    const step = safeSeq(firstStarted.data['step'])!
    const stepKey = JSON.stringify([turn, step])
    const nextSchedule = (schedulesByStep.get(stepKey) ?? []).find((seq) => seq > startedSeq)
    const nextActivity = (activitiesByStep.get(stepKey) ?? []).find((seq) => seq > startedSeq && (nextSchedule === undefined || seq < nextSchedule))
    if (nextActivity === undefined) noActivity.push(startedSeq)
  }
  return { incomplete, noActivity, noActivityChecked }
}

const root = mkdtempSync(join(tmpdir(), 'blackbox-evidence-accept-'))
const sessions = discoverAll().filter((session) => session.runtime === 'dsh')
const baseline = toReliabilitySnapshot(scanReliability({ runtime: 'dsh', limit: 500 }))
writePrivateFileExclusive(join(root, 'before.json'), JSON.stringify(baseline))
const metrics = {
  sessions: sessions.length,
  checkedFullSessions: 0,
  nativeToolFailures: 0,
  classifiedToolFailures: 0,
  toolCountMismatches: 0,
  toolSourceSeqMismatches: 0,
  toolOwnershipMismatches: 0,
  retryIncompleteOracleMismatches: 0,
  retryNoActivityOracleMismatches: 0,
  retryNoActivityComparableCandidates: 0,
  retryOwnershipMismatches: 0,
  caseVerified: 0,
  retryCaseVerified: 0,
  casePrivacyChecks: 0,
}
const captured = new Set<string>()
for (const session of sessions) {
  if (session.size > FULL_LOAD_LIMIT) continue
  const rows = readAllFrames(session.file).flatMap((line): JsonObject[] => { try { return [object(JSON.parse(line))] } catch { return [] } })
  const expected = rows.filter((row) => row['type'] === 'tool/result' && object(object(row['data'])['message'])['isError'] === true).length
  const decoded = decodeSessionWithDiagnostics(session, false, 1)
  const patterns = analyzeReliabilitySession({ runtime: 'dsh', sessionId: session.sessionId, file: session.file, events: decoded.events, partial: false, diagnostics: decoded.diagnostics })
  const actual = patterns.filter((pattern) => pattern.kind === 'tool_failure').reduce((sum, pattern) => sum + pattern.occurrenceCount, 0)
  const failureEvidence = patterns.filter((pattern) => pattern.kind === 'tool_failure').flatMap((pattern) => pattern.evidence)
  metrics.checkedFullSessions++
  metrics.nativeToolFailures += expected
  metrics.classifiedToolFailures += actual
  if (expected !== actual) metrics.toolCountMismatches++
  if (failureEvidence.some((evidence) => evidence.sessionId !== session.sessionId)) metrics.toolOwnershipMismatches++
  const nativeFailureSeqs = rows.filter((row) => row['type'] === 'tool/result' && object(row['data'])['message'] !== undefined && object(object(row['data'])['message'])['isError'] === true).map((row) => safeSeq(row['seq'])).filter((seq): seq is number => seq !== undefined).sort((a, b) => a - b)
  const classifiedFailureSeqs = failureEvidence.map((evidence) => evidence.sourceSeq).filter((seq): seq is number => seq !== undefined).sort((a, b) => a - b)
  if (nativeFailureSeqs.length !== failureEvidence.length || JSON.stringify(nativeFailureSeqs) !== JSON.stringify(classifiedFailureSeqs)) metrics.toolSourceSeqMismatches++

  const startEvents = new Map(decoded.events
    .filter((event) => event.kind === 'llm.retry' && event.session === session.sessionId && event.sourceSeq !== undefined)
    .map((event) => [event.sourceSeq!, event]))
  const noActivityComparable = (sourceSeq: number): boolean => {
    if (decoded.diagnostics.truncatedEvents > 0 || decoded.diagnostics.issues.length > 0) return false
    const startEvent = startEvents.get(sourceSeq)
    return Boolean(startEvent && !decoded.events.some((event) => event.kind === 'raw' && event.seq > startEvent.seq))
  }
  const retryExpected = retryOracle(rows, noActivityComparable)
  metrics.retryNoActivityComparableCandidates += retryExpected.noActivityChecked.length
  const comparableNoActivitySeqs = new Set(retryExpected.noActivityChecked)
  const retryEvidence = patterns.filter((pattern) => pattern.kind === 'retry_incomplete' || pattern.kind === 'retry_started_no_activity').flatMap((pattern) => pattern.evidence.map((evidence) => ({ kind: pattern.kind, evidence })))
  if (retryEvidence.some(({ evidence }) => evidence.sessionId !== session.sessionId)) metrics.retryOwnershipMismatches++
  const actualIncompleteSeqs = retryEvidence.filter((item) => item.kind === 'retry_incomplete').map((item) => item.evidence.sourceSeq).filter((seq): seq is number => seq !== undefined).sort((a, b) => a - b)
  if (JSON.stringify(retryExpected.incomplete.sort((a, b) => a - b)) !== JSON.stringify(actualIncompleteSeqs)) metrics.retryIncompleteOracleMismatches++
  if (retryExpected.noActivityChecked.length > 0) {
    const actualNoActivitySeqs = retryEvidence.filter((item) => item.kind === 'retry_started_no_activity' && item.evidence.sourceSeq !== undefined && comparableNoActivitySeqs.has(item.evidence.sourceSeq)).map((item) => item.evidence.sourceSeq!).sort((a, b) => a - b)
    if (JSON.stringify(retryExpected.noActivity.sort((a, b) => a - b)) !== JSON.stringify(actualNoActivitySeqs)) metrics.retryNoActivityOracleMismatches++
  }
  for (const kind of ['tool.result', 'llm.retry']) {
    if (captured.has(kind)) continue
    const event = decoded.events.find((event) => event.kind === kind && (kind !== 'tool.result' || event.data['ok'] === false))
    if (!event) continue
    const bundle = createCaseBundle(decoded.events, event.seq, 'dsh')
    const serialized = JSON.stringify(bundle, null, 2) + '\n'
    assert.equal(serialized, JSON.stringify(createCaseBundle(decoded.events, event.seq, 'dsh'), null, 2) + '\n')
    assert.ok(!serialized.includes(session.file) && !serialized.includes(session.sessionId))
    metrics.casePrivacyChecks++
    const file = join(root, `${bundle.caseId}.blackbox-case.json`)
    writePrivateFileExclusive(file, serialized)
    assert.equal(statSync(file).mode & 0o777, 0o600)
    verifyCaseBundle(parseCaseBundle(JSON.parse(readFileSync(file, 'utf8'))))
    const copiedRoot = mkdtempSync(join(root, 'offline-verify-'))
    const copiedFile = join(copiedRoot, `${bundle.caseId}.blackbox-case.json`)
    copyFileSync(file, copiedFile)
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('../src/cli.ts', import.meta.url)), 'case', 'verify', copiedFile], { encoding: 'utf8' })
    assert.equal(result.status, 0, '离线分类用例复验未通过')
    metrics.caseVerified++
    if (kind === 'llm.retry') metrics.retryCaseVerified++
    captured.add(kind)
  }
}
assert.equal(metrics.toolCountMismatches, 0)
assert.equal(metrics.toolSourceSeqMismatches, 0)
assert.equal(metrics.toolOwnershipMismatches, 0)
assert.equal(metrics.retryIncompleteOracleMismatches, 0)
assert.equal(metrics.retryNoActivityOracleMismatches, 0)
assert.equal(metrics.retryOwnershipMismatches, 0)
assert.equal(metrics.caseVerified, 2)
assert.equal(metrics.retryCaseVerified, 1)
const candidate = toReliabilitySnapshot(scanReliability({ runtime: 'dsh', limit: 500 }))
writePrivateFileExclusive(join(root, 'after.json'), JSON.stringify(candidate))
const comparison = compareReliabilitySnapshots(baseline, candidate)
assert.equal(comparison.comparable, false)
assert.ok(comparison.warnings.includes('coverage_incomplete'))
assert.ok(comparison.patterns.every((pattern) => pattern.change === 'unchanged'))
process.stdout.write(JSON.stringify({
  scope: 'local DSH logs read only; artifacts private temporary files; no transcripts retained',
  metrics,
  coverage: candidate.coverage,
  snapshotComparison: { comparable: comparison.comparable, warnings: comparison.warnings, summary: comparison.summary },
}, null, 2) + '\n')
