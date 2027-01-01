/** 本机真实 DSH 只读验收：只输出匿名聚合，不保存 transcript 或 session refs。 */
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createCaseBundle, parseCaseBundle, verifyCaseBundle } from '../src/case-bundle.ts'
import { readAllFrames } from '../src/live.ts'
import { analyzeReliabilitySession, scanReliability } from '../src/reliability.ts'
import { compareReliabilitySnapshots, toReliabilitySnapshot } from '../src/reliability-snapshot.ts'
import { isOpaqueRawEvent } from '../src/schema.ts'
import { decodeSessionWithDiagnostics, FULL_LOAD_LIMIT } from '../src/session-source.ts'
import { defaultRoots, discoverAll } from '../src/sources.ts'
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
process.on('exit', () => {
  try { rmSync(root, { recursive: true, force: true }) } catch {}
})
const roots = defaultRoots()
const sessions = discoverAll(roots).filter((session) => session.runtime === 'dsh')
const baseline = toReliabilitySnapshot(scanReliability({ roots, runtime: 'dsh', limit: 500 }))
writePrivateFileExclusive(join(root, 'before.json'), JSON.stringify(baseline))
const metrics = {
  sessions: sessions.length,
  completeCohortSessions: 0,
  checkedFullSessions: 0,
  nativeToolFailures: 0,
  classifiedToolFailures: 0,
  toolCountMismatches: 0,
  toolSourceSeqMismatches: 0,
  toolOwnershipMismatches: 0,
  retryIncompleteOracleMismatches: 0,
  retryNoActivityOracleMismatches: 0,
  retryNoActivityOracleCheckedCandidates: 0,
  retryNoActivityOracleExpectedPositives: 0,
  retryNoActivityProductPositives: 0,
  retryOwnershipMismatches: 0,
  caseVerified: 0,
  retryCaseVerified: 0,
  casePrivacyChecks: 0,
}
const captured = new Set<string>()
const completeCohort = []
for (const session of sessions) {
  if (session.size > FULL_LOAD_LIMIT) continue
  const rows = readAllFrames(session.file).flatMap((line): JsonObject[] => { try { return [object(JSON.parse(line))] } catch { return [] } })
  const expected = rows.filter((row) => row['type'] === 'tool/result' && object(object(row['data'])['message'])['isError'] === true).length
  const decoded = decodeSessionWithDiagnostics(session, false, 1)
  const opaqueRawEvents = decoded.events.filter((event) => isOpaqueRawEvent(event, 'dsh')).length
  if (completeCohort.length < 15 && opaqueRawEvents === 0 && decoded.diagnostics.truncatedEvents === 0 && decoded.diagnostics.issues.length === 0) {
    completeCohort.push(session)
  }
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
    return Boolean(startEvent && !decoded.events.some((event) => event.seq > startEvent.seq && isOpaqueRawEvent(event, session.runtime)))
  }
  const retryExpected = retryOracle(rows, noActivityComparable)
  metrics.retryNoActivityOracleCheckedCandidates += retryExpected.noActivityChecked.length
  metrics.retryNoActivityOracleExpectedPositives += retryExpected.noActivity.length
  const retryEvidence = patterns.filter((pattern) => pattern.kind === 'retry_incomplete' || pattern.kind === 'retry_started_no_activity').flatMap((pattern) => pattern.evidence.map((evidence) => ({ kind: pattern.kind, evidence })))
  if (retryEvidence.some(({ evidence }) => evidence.sessionId !== session.sessionId)) metrics.retryOwnershipMismatches++
  const actualIncompleteSeqs = retryEvidence.filter((item) => item.kind === 'retry_incomplete').map((item) => item.evidence.sourceSeq).filter((seq): seq is number => seq !== undefined).sort((a, b) => a - b)
  if (JSON.stringify(retryExpected.incomplete.sort((a, b) => a - b)) !== JSON.stringify(actualIncompleteSeqs)) metrics.retryIncompleteOracleMismatches++
  const actualNoActivitySeqs = retryEvidence.filter((item) => item.kind === 'retry_started_no_activity' && item.evidence.sourceSeq !== undefined).map((item) => item.evidence.sourceSeq!).sort((a, b) => a - b)
  metrics.retryNoActivityProductPositives += actualNoActivitySeqs.length
  if (JSON.stringify(retryExpected.noActivity.sort((a, b) => a - b)) !== JSON.stringify(actualNoActivitySeqs)) metrics.retryNoActivityOracleMismatches++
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
assert.equal(metrics.retryNoActivityOracleExpectedPositives, metrics.retryNoActivityProductPositives)
assert.equal(metrics.retryOwnershipMismatches, 0)
assert.equal(metrics.caseVerified, 2)
assert.equal(metrics.retryCaseVerified, 1)
const candidate = toReliabilitySnapshot(scanReliability({ roots, runtime: 'dsh', limit: 500 }))
assert.equal(candidate.coverage.unscanned, 0)
assert.equal(candidate.coverage.full, candidate.coverage.discovered)
assert.equal(candidate.coverage.tail, 0)
assert.equal(candidate.coverage.partial, 0)
assert.equal(candidate.coverage.opaqueRawEvents, 0)
assert.equal(candidate.coverage.truncatedEvents, 0)
assert.equal(candidate.coverage.decoderIssues, 0)
assert.equal(candidate.coverage.sourceIntegrityIssues, 0)
writePrivateFileExclusive(join(root, 'after.json'), JSON.stringify(candidate))
const comparison = compareReliabilitySnapshots(baseline, candidate, { sameSessionSet: true })
assert.equal(comparison.comparable, true)
assert.deepEqual(comparison.warnings, [])
assert.ok(comparison.patterns.every((pattern) => pattern.change === 'unchanged'))
assert.equal(completeCohort.length, 15, '完整 DSH cohort 数量改变，需重新审查筛选门槛')
metrics.completeCohortSessions = completeCohort.length

const cohortDshRoot = join(root, 'cohort', 'dsh')
for (const session of completeCohort) {
  const sessionRelativePath = relative(roots.dsh, session.file)
  assert.ok(sessionRelativePath !== '' && !sessionRelativePath.startsWith('..'), 'DSH session must be within its configured root')
  const projectRelativePath = dirname(dirname(sessionRelativePath))
  const sessionDirName = basename(dirname(sessionRelativePath))
  const link = join(cohortDshRoot, projectRelativePath, sessionDirName)
  mkdirSync(dirname(link), { recursive: true })
  symlinkSync(dirname(session.file), link, 'dir')
}
const cohortRoots = {
  dsh: cohortDshRoot,
  claude: join(root, 'cohort', 'claude'),
  codex: join(root, 'cohort', 'codex'),
}
mkdirSync(cohortRoots.claude, { recursive: true })
mkdirSync(cohortRoots.codex, { recursive: true })
const cohortBaseline = toReliabilitySnapshot(scanReliability({ roots: cohortRoots, runtime: 'dsh', limit: 500 }))
const cohortCandidate = toReliabilitySnapshot(scanReliability({ roots: cohortRoots, runtime: 'dsh', limit: 500 }))
const cohortBaselinePath = join(root, 'cohort-before.json')
const cohortCandidatePath = join(root, 'cohort-after.json')
writePrivateFileExclusive(cohortBaselinePath, JSON.stringify(cohortBaseline))
writePrivateFileExclusive(cohortCandidatePath, JSON.stringify(cohortCandidate))
assert.equal(statSync(cohortBaselinePath).mode & 0o777, 0o600)
assert.equal(statSync(cohortCandidatePath).mode & 0o777, 0o600)
const cohortComparison = compareReliabilitySnapshots(
  JSON.parse(readFileSync(cohortBaselinePath, 'utf8')),
  JSON.parse(readFileSync(cohortCandidatePath, 'utf8')),
  { sameSessionSet: true },
)
assert.equal(cohortBaseline.coverage.discovered, 15)
assert.equal(cohortBaseline.coverage.scanned, 15)
assert.equal(cohortBaseline.coverage.full, 15)
// The real 15-session cohort changes as local sessions grow; compare both scans
// against each other instead of pinning yesterday's raw event count.
assert.ok(cohortBaseline.coverage.rawEvents > 0)
assert.equal(cohortBaseline.coverage.opaqueRawEvents, 0)
assert.equal(cohortBaseline.coverage.truncatedEvents, 0)
assert.equal(cohortBaseline.coverage.decoderIssues, 0)
assert.equal(cohortBaseline.coverage.skipped, 0)
assert.equal(cohortBaseline.coverage.partial, 0)
assert.equal(cohortBaseline.coverage.unscanned, 0)
assert.ok(cohortBaseline.patterns.length > 0)
assert.deepEqual(cohortCandidate.coverage, cohortBaseline.coverage)
assert.deepEqual(cohortCandidate.patterns, cohortBaseline.patterns)
assert.equal(cohortComparison.comparable, true)
assert.deepEqual(cohortComparison.warnings, [])
assert.deepEqual(cohortComparison.summary, {
  new: 0,
  increased: 0,
  decreased: 0,
  unchanged: cohortBaseline.patterns.length,
  not_observed: 0,
})
process.stdout.write(JSON.stringify({
  scope: 'local DSH logs read only; artifacts private temporary files; no transcripts retained',
  metrics,
  coverage: candidate.coverage,
  snapshotComparison: { comparable: comparison.comparable, warnings: comparison.warnings, summary: comparison.summary },
  completeCohort: {
    sessions: completeCohort.length,
    patterns: cohortCandidate.patterns.length,
    rawEvents: cohortCandidate.coverage.rawEvents,
    opaqueRawEvents: cohortCandidate.coverage.opaqueRawEvents,
    truncatedEvents: cohortCandidate.coverage.truncatedEvents,
    decoderIssues: cohortCandidate.coverage.decoderIssues,
    comparison: { comparable: cohortComparison.comparable, warnings: cohortComparison.warnings, summary: cohortComparison.summary },
    scope: 'same build and same discovered cohort; not a cross-version fix comparison',
  },
}, null, 2) + '\n')
