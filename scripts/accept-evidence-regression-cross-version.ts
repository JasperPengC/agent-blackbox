/** Cross-version local acceptance against a fixed, private real-DSH cohort. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { compareReliabilitySnapshots, toReliabilitySnapshot } from '../src/reliability-snapshot.ts'
import { isOpaqueRawEvent, type Event } from '../src/schema.ts'
import { decodeSessionWithDiagnostics, FULL_LOAD_LIMIT } from '../src/session-source.ts'
import { defaultRoots, discoverAll } from '../src/sources.ts'

const BASELINE_REF = 'e001da8'
const COHORT_SIZE = 15
const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const CANDIDATE_SOURCE_PATHS = [
  'src/adapters/dsh.ts',
  'src/adapters/dsh-context.ts',
  'src/adapters/dsh-known-markers.ts',
  'src/live.ts',
  'src/reliability.ts',
  'src/schema.ts',
  'src/reliability-command.ts',
  'src/reliability-snapshot.ts',
  'src/session-source.ts',
  'src/sources.ts',
  'web/reliability-comparison.js',
  'web/reliability-comparison.d.ts',
  'web/reliability-view.js',
]
const temporaryRoot = mkdtempSync(join(tmpdir(), 'blackbox-cross-version-'))
process.on('exit', () => {
  try { rmSync(temporaryRoot, { recursive: true, force: true }) } catch {}
})

function loadModule<T extends object>(root: string, relativePath: string): Promise<T> {
  return import(pathToFileURL(join(root, relativePath)).href) as Promise<T>
}

function summarizeByKind(patterns: Array<{ kind: string; occurrenceCount: number }>, comparison: ReturnType<typeof compareReliabilitySnapshots>) {
  const kinds = [...new Set([...patterns.map((pattern) => pattern.kind), ...comparison.patterns.map((pattern) => pattern.kind)])].sort()
  return kinds.map((kind) => {
    const before = patterns.filter((pattern) => pattern.kind === kind)
    const compared = comparison.patterns.filter((pattern) => pattern.kind === kind)
    return {
      kind,
      beforePatterns: before.length,
      afterPatterns: compared.filter((pattern) => pattern.afterCount > 0).length,
      beforeOccurrences: before.reduce((sum, pattern) => sum + pattern.occurrenceCount, 0),
      afterOccurrences: compared.reduce((sum, pattern) => sum + pattern.afterCount, 0),
      delta: compared.reduce((sum, pattern) => sum + pattern.delta, 0),
      changedFingerprints: compared.filter((pattern) => pattern.change !== 'unchanged').length,
    }
  })
}

function occurrencesOfKind(patterns: Array<{ kind: string; occurrenceCount: number }>, kind: string) {
  return patterns.filter((pattern) => pattern.kind === kind).reduce((sum, pattern) => sum + pattern.occurrenceCount, 0)
}

function dshEvent(seq: number, kind: Event['kind'], data: Record<string, unknown> = {}): Event {
  return { v: 1, seq, t: seq * 100, run: 'synthetic-run', session: 'synthetic-session', agent: 'synthetic-agent', kind, data }
}

function retryEvent(seq: number, phase: 'scheduled' | 'started', sourceSeq: number) {
  return dshEvent(seq, 'llm.retry', {
    phase,
    retryId: 'synthetic-retry',
    retry: 1,
    maxRetries: 3,
    provider: 'opencode-go',
    source: { runtime: 'dsh', type: phase === 'scheduled' ? 'llm/retry' : 'llm/retry-started', seq: sourceSeq, turn: 2, step: 4 },
  })
}

function sourceState(sessions: Array<{ file: string }>) {
  return sessions.map(({ file }) => {
    const stat = statSync(file)
    return { file, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs, dev: stat.dev, ino: stat.ino }
  }).sort((a, b) => a.file.localeCompare(b.file))
}

function sourceIntegrityIssues(sessions: any[], full: boolean): number {
  let issues = 0
  for (const session of sessions) {
    if (!full && session.size > FULL_LOAD_LIMIT) continue
    if (decodeSessionWithDiagnostics(session, full, 1).sourceIntegrity?.complete !== true) issues++
  }
  return issues
}

function rawSourceType(event: any): string | undefined {
  if (event?.kind !== 'raw' || typeof event.data?.line !== 'string') return undefined
  const line = event.data.line as string
  try {
    const parsed = JSON.parse(line)
    return typeof parsed?.type === 'string' ? parsed.type : undefined
  } catch {
    // DSH persists the event type first; this also identifies a deliberately
    // truncated raw prefix without trying to parse or retain its payload.
    return line.match(/^\s*\{\s*"type"\s*:\s*"([^"\\]+)"\s*,/)?.[1]
  }
}

function rawSourceSeq(event: any): number | undefined {
  if (event?.kind !== 'raw' || typeof event.data?.line !== 'string') return undefined
  const line = event.data.line as string
  try {
    const parsed = JSON.parse(line)
    return Number.isSafeInteger(parsed?.seq) && parsed.seq >= 0 ? parsed.seq : undefined
  } catch {
    const match = line.match(/"seq"\s*:\s*(0|[1-9]\d*)/)
    if (!match) return undefined
    const seq = Number(match[1])
    return Number.isSafeInteger(seq) ? seq : undefined
  }
}

/** Acceptance-only full read: keep the product's fast tail default unchanged. */
function scanFullReliability(
  reliability: { analyzeReliabilitySession: (input: any) => any[] },
  sessions: any[],
  decode: (session: any, full: boolean, depth: number) => any,
) {
  const coverage = {
    discovered: sessions.length,
    scanned: 0,
    skipped: 0,
    partial: 0,
    unscanned: 0,
    full: 0,
    tail: 0,
    rawEvents: 0,
    opaqueRawEvents: 0,
    truncatedEvents: 0,
    decoderIssues: 0,
    sourceIntegrityIssues: 0,
    warnings: [] as string[],
  }
  const aggregate = new Map<string, {
    pattern: any
    occurrenceCount: number
    sessionCount: number
    evidence: any[]
  }>()
  let projectedCompactionSummaryCalls = 0
  let rawCompactionSummaryEvents = 0
  let truncatedCompactionSummaryEvents = 0
  let rawDeveloperMessageEvents = 0
  let truncatedDeveloperMessageEvents = 0
  let projectedDeveloperMessageEvents = 0
  let rawModelSelectionEvents = 0
  let projectedModelSelectionEvents = 0
  const schemaSequencesByFile = new Map<string, {
    rawCompactionSummary: number[]
    projectedCompactionSummary: number[]
    rawDeveloperMessage: number[]
    projectedDeveloperMessage: number[]
    truncatedDeveloperMessage: number[]
    rawModelSelection: number[]
    projectedModelSelection: number[]
    rawApproval: number[]
    projectedApproval: number[]
    rawImageOffload: number[]
    projectedImageOffload: number[]
    rawKnownMarker: string[]
    projectedKnownMarker: string[]
  }>()

  for (const session of sessions) {
    try {
      const decoded = decode(session, true, 1)
      const integrity = decoded.sourceIntegrity ?? decodeSessionWithDiagnostics(session, true, 1).sourceIntegrity
      const sequenceAudit = {
        rawCompactionSummary: [] as number[],
        projectedCompactionSummary: [] as number[],
        rawDeveloperMessage: [] as number[],
        projectedDeveloperMessage: [] as number[],
        truncatedDeveloperMessage: [] as number[],
        rawModelSelection: [] as number[],
        projectedModelSelection: [] as number[],
        rawApproval: [] as number[],
        projectedApproval: [] as number[],
        rawImageOffload: [] as number[],
        projectedImageOffload: [] as number[],
        rawKnownMarker: [] as string[],
        projectedKnownMarker: [] as string[],
      }
      coverage.scanned++
      coverage.full++
      coverage.rawEvents += decoded.diagnostics.rawEvents
      coverage.opaqueRawEvents += decoded.events.filter((event: any) => isOpaqueRawEvent(event, session.runtime)).length
      coverage.truncatedEvents += decoded.diagnostics.truncatedEvents
      coverage.decoderIssues += decoded.diagnostics.issues.length
      if (integrity?.complete !== true) coverage.sourceIntegrityIssues++
      projectedCompactionSummaryCalls += decoded.events.filter((event: any) =>
        event.kind === 'llm.activity' && event.data?.source?.type === 'compaction/summary',
      ).length
      projectedDeveloperMessageEvents += decoded.events.filter((event: any) =>
        event.kind === 'raw' && event.data?.stream === 'dsh-schema-projected' && event.data?.line === 'developer/message',
      ).length
      projectedModelSelectionEvents += decoded.events.filter((event: any) =>
        event.kind === 'raw' && event.data?.stream === 'dsh-schema-projected' && event.data?.line === 'model/selection',
      ).length
      for (const event of decoded.events) {
        if (event.kind === 'llm.activity' && event.data?.source?.type === 'compaction/summary') {
          const seq = event.data?.source?.seq
          if (Number.isSafeInteger(seq) && seq >= 0) sequenceAudit.projectedCompactionSummary.push(seq)
          continue
        }
        if (event.kind !== 'raw') continue
        if (event.data['stream'] === 'dsh-schema-projected') {
          const projectedSeq = event.data?.source?.seq
          if (Number.isSafeInteger(projectedSeq) && projectedSeq >= 0) {
            if (event.data['line'] === 'model/selection') sequenceAudit.projectedModelSelection.push(projectedSeq)
            if (event.data['line'] === 'approval/asked' || event.data['line'] === 'approval/decided') sequenceAudit.projectedApproval.push(projectedSeq)
            if (event.data['line'] === 'image/offload') sequenceAudit.projectedImageOffload.push(projectedSeq)
            if ([
              'team/member', 'team/message/queued', 'team/message/delivered',
              'compaction/start', 'compaction/end', 'compaction/prune', 'goal/change',
              'subagent/descriptor', 'team/task', 'session/end-seed', 'session-log-deepseek/delivery-accepted',
            ].includes(String(event.data['line']))) {
              sequenceAudit.projectedKnownMarker.push(`${event.data['line']}\0${projectedSeq}`)
            }
          }
          if ([
            'model/selection', 'approval/asked', 'approval/decided', 'image/offload',
            'team/member', 'team/message/queued', 'team/message/delivered',
            'compaction/start', 'compaction/end', 'compaction/prune', 'goal/change',
            'subagent/descriptor', 'team/task', 'session/end-seed', 'session-log-deepseek/delivery-accepted',
          ].includes(String(event.data['line']))) continue
        }
        const type = rawSourceType(event)
        const seq = rawSourceSeq(event)
        if ((type === 'approval/asked' || type === 'approval/decided') && seq !== undefined) sequenceAudit.rawApproval.push(seq)
        if (type === 'image/offload' && seq !== undefined) sequenceAudit.rawImageOffload.push(seq)
        if (type !== undefined && [
          'team/member', 'team/message/queued', 'team/message/delivered',
          'compaction/start', 'compaction/end', 'compaction/prune', 'goal/change',
          'subagent/descriptor', 'team/task', 'session/end-seed', 'session-log-deepseek/delivery-accepted',
        ].includes(type) && seq !== undefined) {
          sequenceAudit.rawKnownMarker.push(`${type}\0${seq}`)
        }
        if (type === 'model/selection' && seq !== undefined) {
          sequenceAudit.rawModelSelection.push(seq)
          rawModelSelectionEvents++
        }
        if (type === 'compaction/summary' && seq !== undefined) sequenceAudit.rawCompactionSummary.push(seq)
        if (type === 'developer/message' && seq !== undefined) {
          sequenceAudit.rawDeveloperMessage.push(seq)
          if (event.data['truncated'] === true) sequenceAudit.truncatedDeveloperMessage.push(seq)
        }
        if (event.data['stream'] === 'dsh-schema-projected' && event.data['line'] === 'developer/message') {
          const projectedSeq = event.data?.source?.seq
          if (Number.isSafeInteger(projectedSeq) && projectedSeq >= 0) sequenceAudit.projectedDeveloperMessage.push(projectedSeq)
        }
        if (type === 'compaction/summary') {
          rawCompactionSummaryEvents++
          if (event.data['truncated'] === true) truncatedCompactionSummaryEvents++
        }
        if (type === 'developer/message') {
          rawDeveloperMessageEvents++
          if (event.data['truncated'] === true) truncatedDeveloperMessageEvents++
        }
      }
      schemaSequencesByFile.set(session.file, sequenceAudit)

      const localPatterns = reliability.analyzeReliabilitySession({
        runtime: session.runtime,
        sessionId: session.sessionId,
        file: session.file,
        events: decoded.events,
        partial: false,
        diagnostics: decoded.diagnostics,
      })
      for (const local of localPatterns) {
        let target = aggregate.get(local.fingerprint)
        if (!target) {
          target = { pattern: local, occurrenceCount: 0, sessionCount: 0, evidence: [] }
          aggregate.set(local.fingerprint, target)
        }
        target.occurrenceCount += local.occurrenceCount
        target.sessionCount += local.sessionCount
        target.evidence.push(...local.evidence)
      }
    } catch {
      coverage.skipped++
    }
  }

  if (coverage.skipped > 0) coverage.warnings.push('some_sessions_unreadable')
  if (coverage.opaqueRawEvents > 0) coverage.warnings.push('opaque_raw_events_present')
  if (coverage.truncatedEvents > 0) coverage.warnings.push('truncated_events_present')
  if (coverage.decoderIssues > 0) coverage.warnings.push('decoder_issues_present')
  if (coverage.sourceIntegrityIssues > 0) coverage.warnings.push('source_integrity_incomplete')

  const patterns = [...aggregate.values()].map(({ pattern, occurrenceCount, sessionCount, evidence }) => ({
    ...pattern,
    occurrenceCount,
    sessionCount,
    repeated: sessionCount >= 2,
    evidence: evidence.sort((a, b) => a.runtime.localeCompare(b.runtime) || a.sessionId.localeCompare(b.sessionId) || a.file.localeCompare(b.file) || a.seq - b.seq).slice(0, 12),
  }))
  patterns.sort((a, b) => Number(b.repeated) - Number(a.repeated) || b.sessionCount - a.sessionCount || b.occurrenceCount - a.occurrenceCount || a.fingerprint.localeCompare(b.fingerprint))
  return {
    report: { patterns, coverage },
    projectedCompactionSummaryCalls,
    rawCompactionSummaryEvents,
    truncatedCompactionSummaryEvents,
    rawDeveloperMessageEvents,
    truncatedDeveloperMessageEvents,
    projectedDeveloperMessageEvents,
    rawModelSelectionEvents,
    projectedModelSelectionEvents,
    schemaSequencesByFile,
  }
}

const baselineCommit = execFileSync('git', ['rev-parse', BASELINE_REF], { cwd: REPO_ROOT, encoding: 'utf8' }).trim()
const candidateCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim()
const dirtyCandidateSource = execFileSync('git', ['status', '--porcelain', '--', ...CANDIDATE_SOURCE_PATHS], { cwd: REPO_ROOT, encoding: 'utf8' }).trim()
assert.equal(dirtyCandidateSource, '', '先提交 analyzer/comparator 改动，再记录可复现的 candidate commit')
const archivePath = join(temporaryRoot, 'baseline.tar')
const baselineRoot = join(temporaryRoot, 'baseline')
mkdirSync(baselineRoot)
writeFileSync(archivePath, execFileSync('git', ['archive', '--format=tar', BASELINE_REF], { cwd: REPO_ROOT, maxBuffer: 128 * 1024 * 1024 }), { mode: 0o600 })
execFileSync('tar', ['-xf', archivePath, '-C', baselineRoot], { stdio: 'ignore' })
rmSync(archivePath, { force: true })

const baselineReliability = await loadModule<{
  scanReliability: (options: object) => { patterns: Array<{ kind: string; occurrenceCount: number }>; coverage: Record<string, any> }
  analyzeReliabilitySession: (input: any) => Array<{ kind: string; occurrenceCount: number }>
}>(baselineRoot, 'src/reliability.ts')
const baselineSnapshots = await loadModule<{ toReliabilitySnapshot: (report: object) => any }>(baselineRoot, 'src/reliability-snapshot.ts')
const baselineSessionsApi = await loadModule<{ discoverAll: (roots: object) => any[] }>(baselineRoot, 'src/sources.ts')
const baselineDecoder = await loadModule<{ decodeSessionWithDiagnostics: (session: any, tail: boolean, window: number) => any }>(baselineRoot, 'src/session-source.ts')
const candidateReliability = await import('../src/reliability.ts')

const syntheticBoundaryEvents = [
  retryEvent(0, 'scheduled', 10),
  retryEvent(1, 'started', 11),
  dshEvent(2, 'raw', { stream: 'dsh-internal' }),
]
const syntheticOracleOccurrences = Number(
  syntheticBoundaryEvents.some((event) => event.kind === 'llm.retry' && event.data['phase'] === 'scheduled') &&
  syntheticBoundaryEvents.some((event) => event.kind === 'llm.retry' && event.data['phase'] === 'started') &&
  !syntheticBoundaryEvents.some((event) => event.kind === 'llm.activity') &&
  syntheticBoundaryEvents.filter((event) => event.seq > 1 && event.kind === 'raw').every((event) => event.data['stream'] === 'dsh-internal'),
)
const syntheticInput = {
  runtime: 'dsh' as const, sessionId: 'synthetic-session', file: '<synthetic>', events: syntheticBoundaryEvents, partial: false,
  diagnostics: { rawEvents: 1, truncatedEvents: 0, issues: [] },
}
const syntheticBaselinePatterns = baselineReliability.analyzeReliabilitySession(syntheticInput)
const syntheticCandidatePatterns = candidateReliability.analyzeReliabilitySession(syntheticInput)
const syntheticBaselineOccurrences = occurrencesOfKind(syntheticBaselinePatterns, 'retry_started_no_activity')
const syntheticCandidateOccurrences = occurrencesOfKind(syntheticCandidatePatterns, 'retry_started_no_activity')
assert.equal(syntheticOracleOccurrences, 1)
assert.equal(syntheticBaselineOccurrences, 0, '修复前应被已知内部 raw 错误阻断')
assert.equal(syntheticCandidateOccurrences, syntheticOracleOccurrences, '修复后应匹配独立合成 oracle')

const roots = defaultRoots()
const discovered = discoverAll(roots).filter((session) => session.runtime === 'dsh')
const cohort = []
for (const session of discovered) {
  if (session.size > FULL_LOAD_LIMIT) continue
  const decoded = decodeSessionWithDiagnostics(session, false, 1)
  const opaqueRawEvents = decoded.events.filter((event) => isOpaqueRawEvent(event, 'dsh')).length
  if (opaqueRawEvents === 0 && decoded.diagnostics.truncatedEvents === 0 && decoded.diagnostics.issues.length === 0) cohort.push(session)
  if (cohort.length === COHORT_SIZE) break
}
assert.equal(cohort.length, COHORT_SIZE, '完整 DSH cohort 数量改变，需重新审查筛选门槛')

const cohortDshRoot = join(temporaryRoot, 'cohort', 'dsh')
for (const session of cohort) {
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
  claude: join(temporaryRoot, 'cohort', 'claude'),
  codex: join(temporaryRoot, 'cohort', 'codex'),
}
mkdirSync(cohortRoots.claude, { recursive: true })
mkdirSync(cohortRoots.codex, { recursive: true })

const baselineDiscovered = baselineSessionsApi.discoverAll(cohortRoots).filter((session) => session.runtime === 'dsh')
const candidateDiscovered = discoverAll(cohortRoots).filter((session) => session.runtime === 'dsh')
assert.equal(baselineDiscovered.length, COHORT_SIZE)
assert.equal(candidateDiscovered.length, COHORT_SIZE)
assert.deepEqual(baselineDiscovered.map((session) => session.file).sort(), candidateDiscovered.map((session) => session.file).sort())
const cohortState = sourceState(baselineDiscovered)

const baselineReport = baselineReliability.scanReliability({ roots: cohortRoots, runtime: 'dsh', limit: 500 })
const candidateReport = (await import('../src/reliability.ts')).scanReliability({ roots: cohortRoots, runtime: 'dsh', limit: 500 })
const baselineV1 = baselineSnapshots.toReliabilitySnapshot(baselineReport)
const candidateV2 = toReliabilitySnapshot(candidateReport)
assert.equal(baselineV1.schemaVersion, 1)
assert.equal(candidateV2.schemaVersion, 3)
assert.equal(baselineV1.coverage.discovered, COHORT_SIZE)
assert.equal(candidateV2.coverage.discovered, COHORT_SIZE)
assert.equal(baselineV1.coverage.full, COHORT_SIZE)
assert.equal(candidateV2.coverage.full, COHORT_SIZE)

let oldRawEvents = 0
let oldOpaqueRawEvents = 0
let oldCompactionSummaryEvents = 0
let oldDeveloperMessageEvents = 0
let oldModelSelectionEvents = 0
let oldTruncatedCompactionSummaryEvents = 0
let oldTruncatedDeveloperMessageEvents = 0
let candidateProjectedCompactionEvents = 0
let candidateProjectedDeveloperMessages = 0
let candidateProjectedModelSelections = 0
let candidateProjectedApprovalRows = 0
let candidateProjectedImageRows = 0
let candidateProjectedKnownMarkerRows = 0
let cohortSourceIntegrityIssues = 0
for (const session of baselineDiscovered) {
  const decoded = baselineDecoder.decodeSessionWithDiagnostics(session, false, 1)
  oldRawEvents += decoded.diagnostics.rawEvents
  oldOpaqueRawEvents += decoded.events.filter((event: { kind: string; data: Record<string, unknown> }) => event.kind === 'raw' && event.data['stream'] !== 'dsh-internal').length
  oldCompactionSummaryEvents += decoded.events.filter((event: any) => rawSourceType(event) === 'compaction/summary').length
  oldDeveloperMessageEvents += decoded.events.filter((event: any) => rawSourceType(event) === 'developer/message').length
  oldModelSelectionEvents += decoded.events.filter((event: any) => rawSourceType(event) === 'model/selection').length
  oldTruncatedCompactionSummaryEvents += decoded.events.filter((event: any) => rawSourceType(event) === 'compaction/summary' && event.data['truncated'] === true).length
  oldTruncatedDeveloperMessageEvents += decoded.events.filter((event: any) => rawSourceType(event) === 'developer/message' && event.data['truncated'] === true).length
  assert.equal(decoded.diagnostics.issues.length, 0)

  const current = decodeSessionWithDiagnostics(session, false, 1)
  if (current.sourceIntegrity?.complete !== true) cohortSourceIntegrityIssues++
  candidateProjectedCompactionEvents += current.events.filter((event: any) =>
    event.kind === 'llm.activity' && event.data?.source?.type === 'compaction/summary',
  ).length
  candidateProjectedDeveloperMessages += current.events.filter((event: any) =>
    event.kind === 'raw' && event.data['stream'] === 'dsh-schema-projected' && event.data['line'] === 'developer/message',
  ).length
  candidateProjectedModelSelections += current.events.filter((event: any) =>
    event.kind === 'raw' && event.data['stream'] === 'dsh-schema-projected' && event.data['line'] === 'model/selection',
  ).length
  candidateProjectedApprovalRows += current.events.filter((event: any) =>
    event.kind === 'raw' && event.data['stream'] === 'dsh-schema-projected' && (event.data['line'] === 'approval/asked' || event.data['line'] === 'approval/decided'),
  ).length
  candidateProjectedImageRows += current.events.filter((event: any) =>
    event.kind === 'raw' && event.data['stream'] === 'dsh-schema-projected' && event.data['line'] === 'image/offload',
  ).length
  candidateProjectedKnownMarkerRows += current.events.filter((event: any) =>
    event.kind === 'raw' && event.data['stream'] === 'dsh-schema-projected' && [
      'team/member', 'team/message/queued', 'team/message/delivered',
      'compaction/start', 'compaction/end', 'compaction/prune', 'goal/change',
      'subagent/descriptor', 'team/task', 'session/end-seed', 'session-log-deepseek/delivery-accepted',
    ].includes(String(event.data['line'])),
  ).length
  assert.equal(current.diagnostics.truncatedEvents, 0)
  assert.equal(current.diagnostics.issues.length, 0)
}
assert.equal(oldCompactionSummaryEvents, candidateProjectedCompactionEvents)
assert.equal(oldDeveloperMessageEvents, candidateProjectedDeveloperMessages)
assert.equal(oldModelSelectionEvents, candidateProjectedModelSelections)
assert.equal(oldRawEvents, baselineV1.coverage.rawEvents)
assert.equal(oldRawEvents - oldCompactionSummaryEvents, candidateV2.coverage.rawEvents)
assert.equal(oldOpaqueRawEvents - oldCompactionSummaryEvents - oldDeveloperMessageEvents - oldModelSelectionEvents - candidateProjectedApprovalRows - candidateProjectedImageRows - candidateProjectedKnownMarkerRows, 0)
assert.equal(oldTruncatedCompactionSummaryEvents + oldTruncatedDeveloperMessageEvents, baselineV1.coverage.truncatedEvents)
assert.equal(baselineV1.coverage.truncatedEvents - oldTruncatedCompactionSummaryEvents - oldTruncatedDeveloperMessageEvents, candidateV2.coverage.truncatedEvents)
assert.equal(candidateV2.coverage.opaqueRawEvents, 0)

// Schema v1 is deliberately rejected by the product comparator. For this acceptance-only
// comparison, lift the old snapshot using opaque counts re-read by the old version's own decoder.
const directComparison = compareReliabilitySnapshots(baselineV1, candidateV2, { sameSessionSet: true })
assert.ok(directComparison.warnings.includes('invalid_before_snapshot'))
const baselineV2 = {
  schemaVersion: 3,
  patterns: baselineV1.patterns,
  coverage: {
    ...baselineV1.coverage,
    rawEvents: oldRawEvents - oldCompactionSummaryEvents,
    opaqueRawEvents: oldOpaqueRawEvents - oldCompactionSummaryEvents - oldDeveloperMessageEvents - oldModelSelectionEvents - candidateProjectedApprovalRows - candidateProjectedImageRows - candidateProjectedKnownMarkerRows,
    truncatedEvents: baselineV1.coverage.truncatedEvents - oldTruncatedCompactionSummaryEvents - oldTruncatedDeveloperMessageEvents,
    sourceIntegrityIssues: cohortSourceIntegrityIssues,
    warnings: baselineV1.coverage.warnings.flatMap((warning: string) => {
      if (warning === 'raw_events_present') return oldOpaqueRawEvents - oldCompactionSummaryEvents - oldDeveloperMessageEvents - oldModelSelectionEvents - candidateProjectedApprovalRows - candidateProjectedImageRows - candidateProjectedKnownMarkerRows === 0 ? [] : ['opaque_raw_events_present']
      if (warning === 'truncated_events_present') return baselineV1.coverage.truncatedEvents - oldTruncatedCompactionSummaryEvents - oldTruncatedDeveloperMessageEvents === 0 ? [] : ['truncated_events_present']
      return [warning]
    }).concat(cohortSourceIntegrityIssues > 0 ? ['source_integrity_incomplete'] : []).sort(),
  },
}
const comparison = compareReliabilitySnapshots(baselineV2, candidateV2, { sameSessionSet: true })
assert.equal(comparison.comparable, true, `跨版本 cohort coverage 不可比：${comparison.warnings.join(', ')}`)
assert.deepEqual(baselineV2.coverage, candidateV2.coverage)

const baselineAllSessions = baselineSessionsApi.discoverAll(roots).filter((session) => session.runtime === 'dsh')
const candidateAllSessions = discoverAll(roots).filter((session) => session.runtime === 'dsh')
assert.deepEqual(baselineAllSessions.map((session) => session.file).sort(), candidateAllSessions.map((session) => session.file).sort())
const fullState = sourceState(baselineAllSessions)
const baselineFullReport = baselineReliability.scanReliability({ roots, runtime: 'dsh', limit: 500 })
const candidateFullReport = (await import('../src/reliability.ts')).scanReliability({ roots, runtime: 'dsh', limit: 500 })
const baselineFullV1 = baselineSnapshots.toReliabilitySnapshot(baselineFullReport)
const candidateFullV2 = toReliabilitySnapshot(candidateFullReport)
assert.equal(baselineFullV1.coverage.discovered, baselineAllSessions.length)
assert.equal(candidateFullV2.coverage.discovered, candidateAllSessions.length)
assert.equal(baselineFullV1.coverage.discovered, candidateFullV2.coverage.discovered)
assert.equal(candidateFullV2.coverage.full, candidateAllSessions.length, '候选 DSH reliability scan 必须全读所有会话')
assert.equal(candidateFullV2.coverage.tail, 0)
assert.equal(candidateFullV2.coverage.partial, 0)
assert.equal(candidateFullV2.coverage.opaqueRawEvents, 0)
assert.equal(candidateFullV2.coverage.truncatedEvents, 0)
assert.equal(candidateFullV2.coverage.decoderIssues, 0)
assert.equal(candidateFullV2.coverage.sourceIntegrityIssues, 0)
let fullOldRawEvents = 0
let fullOldOpaqueRawEvents = 0
const defaultSourceIntegrityIssues = sourceIntegrityIssues(baselineAllSessions, false)
for (const session of baselineAllSessions) {
  const decoded = baselineDecoder.decodeSessionWithDiagnostics(session, false, 1)
  fullOldRawEvents += decoded.diagnostics.rawEvents
  fullOldOpaqueRawEvents += decoded.events.filter((event: { kind: string; data: Record<string, unknown> }) => event.kind === 'raw' && event.data['stream'] !== 'dsh-internal').length
}
assert.equal(fullOldRawEvents, baselineFullV1.coverage.rawEvents)
const baselineFullV2 = {
  schemaVersion: 3,
  patterns: baselineFullV1.patterns,
  coverage: {
    ...baselineFullV1.coverage,
    opaqueRawEvents: fullOldOpaqueRawEvents,
    sourceIntegrityIssues: defaultSourceIntegrityIssues,
    warnings: baselineFullV1.coverage.warnings.flatMap((warning: string) => {
      if (warning !== 'raw_events_present') return [warning]
      return fullOldOpaqueRawEvents === 0 ? [] : ['opaque_raw_events_present']
    }).concat(defaultSourceIntegrityIssues > 0 ? ['source_integrity_incomplete'] : []).sort(),
  },
}
const defaultPolicyComparison = compareReliabilitySnapshots(baselineFullV2, candidateFullV2, { sameSessionSet: true })
assert.equal(defaultPolicyComparison.comparable, false)
assert.ok(defaultPolicyComparison.warnings.includes('coverage_incomplete'))
assert.ok(defaultPolicyComparison.patterns.length > 0)

// Re-run both versions with an explicit full read. The baseline used a tail policy while the
// candidate reliability scan now reads DSH sessions fully in its worker; compare this policy
// transition separately from the full-read cross-version result below.
const baselineDeepScan = scanFullReliability(baselineReliability, baselineAllSessions, baselineDecoder.decodeSessionWithDiagnostics)
const candidateDeepScan = scanFullReliability(candidateReliability, candidateAllSessions, decodeSessionWithDiagnostics)
const baselineDeepV1 = baselineSnapshots.toReliabilitySnapshot(baselineDeepScan.report)
const candidateDeepV2 = toReliabilitySnapshot(candidateDeepScan.report)
const projectedCompactionCalls = candidateDeepScan.projectedCompactionSummaryCalls
const projectedDeveloperMessages = candidateDeepScan.projectedDeveloperMessageEvents
const projectedModelSelections = candidateDeepScan.projectedModelSelectionEvents
let matchedProjectedDeveloperTruncations = 0
let baselineCompactionSeqCount = 0
let baselineDeveloperSeqCount = 0
let candidateCompactionProjectionSeqCount = 0
let candidateDeveloperProjectionSeqCount = 0
let candidateDeveloperRawSeqCount = 0
let baselineModelSelectionSeqCount = 0
let candidateModelSelectionProjectionSeqCount = 0
let candidateModelSelectionRawSeqCount = 0
let baselineApprovalSeqCount = 0
let candidateApprovalProjectionSeqCount = 0
let candidateApprovalRawSeqCount = 0
let baselineImageOffloadSeqCount = 0
let candidateImageOffloadProjectionSeqCount = 0
let candidateImageOffloadRawSeqCount = 0
let baselineKnownMarkerCount = 0
let candidateKnownMarkerProjectionCount = 0
let candidateKnownMarkerRawCount = 0
for (const session of baselineAllSessions) {
  const baselineSequences = baselineDeepScan.schemaSequencesByFile.get(session.file)
  const candidateSequences = candidateDeepScan.schemaSequencesByFile.get(session.file)
  assert.ok(baselineSequences && candidateSequences, '每个 full-read 会话都必须有 schema sequence audit')
  const sorted = (values: number[]) => [...values].sort((a, b) => a - b)
  const sortedKeys = (values: string[]) => [...values].sort()
  assert.equal(new Set(baselineSequences.rawCompactionSummary).size, baselineSequences.rawCompactionSummary.length)
  assert.equal(new Set(candidateSequences.projectedCompactionSummary).size, candidateSequences.projectedCompactionSummary.length)
  assert.deepEqual(
    sorted(candidateSequences.projectedCompactionSummary),
    sorted(baselineSequences.rawCompactionSummary),
    'compaction projection 必须与同一会话中的 baseline raw seq 一一对应',
  )
  const candidateDeveloperSeqs = [...candidateSequences.rawDeveloperMessage, ...candidateSequences.projectedDeveloperMessage]
  assert.equal(new Set(baselineSequences.rawDeveloperMessage).size, baselineSequences.rawDeveloperMessage.length)
  assert.equal(new Set(candidateDeveloperSeqs).size, candidateDeveloperSeqs.length)
  assert.deepEqual(
    sorted(candidateDeveloperSeqs),
    sorted(baselineSequences.rawDeveloperMessage),
    'developer/message projection 必须保留同一会话的每个原生 seq 一次',
  )
  const projectedDeveloperSeqs = new Set(candidateSequences.projectedDeveloperMessage)
  matchedProjectedDeveloperTruncations += baselineSequences.truncatedDeveloperMessage.filter((seq) => projectedDeveloperSeqs.has(seq)).length
  const candidateModelSelectionSeqs = [...candidateSequences.rawModelSelection, ...candidateSequences.projectedModelSelection]
  assert.equal(new Set(baselineSequences.rawModelSelection).size, baselineSequences.rawModelSelection.length)
  assert.equal(new Set(candidateModelSelectionSeqs).size, candidateModelSelectionSeqs.length)
  assert.deepEqual(
    sorted(candidateModelSelectionSeqs),
    sorted(baselineSequences.rawModelSelection),
    'model/selection projection 必须保留同一会话的每个原生 seq 一次',
  )
  const candidateApprovalSeqs = [...candidateSequences.rawApproval, ...candidateSequences.projectedApproval]
  assert.equal(new Set(baselineSequences.rawApproval).size, baselineSequences.rawApproval.length)
  assert.equal(new Set(candidateApprovalSeqs).size, candidateApprovalSeqs.length)
  assert.deepEqual(sorted(candidateApprovalSeqs), sorted(baselineSequences.rawApproval), 'approval projection 必须保留每条 asked/decided 原生 seq 一次')
  const candidateImageOffloadSeqs = [...candidateSequences.rawImageOffload, ...candidateSequences.projectedImageOffload]
  assert.equal(new Set(baselineSequences.rawImageOffload).size, baselineSequences.rawImageOffload.length)
  assert.equal(new Set(candidateImageOffloadSeqs).size, candidateImageOffloadSeqs.length)
  assert.deepEqual(sorted(candidateImageOffloadSeqs), sorted(baselineSequences.rawImageOffload), 'image/offload projection 必须保留每条原生 seq 一次')
  baselineCompactionSeqCount += baselineSequences.rawCompactionSummary.length
  baselineDeveloperSeqCount += baselineSequences.rawDeveloperMessage.length
  baselineModelSelectionSeqCount += baselineSequences.rawModelSelection.length
  candidateCompactionProjectionSeqCount += candidateSequences.projectedCompactionSummary.length
  candidateDeveloperProjectionSeqCount += candidateSequences.projectedDeveloperMessage.length
  candidateDeveloperRawSeqCount += candidateSequences.rawDeveloperMessage.length
  candidateModelSelectionProjectionSeqCount += candidateSequences.projectedModelSelection.length
  candidateModelSelectionRawSeqCount += candidateSequences.rawModelSelection.length
  baselineApprovalSeqCount += baselineSequences.rawApproval.length
  candidateApprovalProjectionSeqCount += candidateSequences.projectedApproval.length
  candidateApprovalRawSeqCount += candidateSequences.rawApproval.length
  baselineImageOffloadSeqCount += baselineSequences.rawImageOffload.length
  candidateImageOffloadProjectionSeqCount += candidateSequences.projectedImageOffload.length
  candidateImageOffloadRawSeqCount += candidateSequences.rawImageOffload.length
  const candidateKnownMarkerKeys = [...candidateSequences.rawKnownMarker, ...candidateSequences.projectedKnownMarker]
  assert.equal(new Set(baselineSequences.rawKnownMarker).size, baselineSequences.rawKnownMarker.length)
  assert.equal(new Set(candidateKnownMarkerKeys).size, candidateKnownMarkerKeys.length)
  assert.deepEqual(sortedKeys(candidateKnownMarkerKeys), sortedKeys(baselineSequences.rawKnownMarker), 'schema marker projection 必须保留每个原生 type/seq 键一次')
  baselineKnownMarkerCount += baselineSequences.rawKnownMarker.length
  candidateKnownMarkerProjectionCount += candidateSequences.projectedKnownMarker.length
  candidateKnownMarkerRawCount += candidateSequences.rawKnownMarker.length
}
assert.ok(projectedCompactionCalls > 0)
assert.equal(baselineCompactionSeqCount, baselineDeepScan.rawCompactionSummaryEvents)
assert.equal(candidateCompactionProjectionSeqCount, projectedCompactionCalls)
assert.equal(candidateDeveloperProjectionSeqCount, projectedDeveloperMessages)
assert.equal(baselineDeveloperSeqCount, baselineDeepScan.rawDeveloperMessageEvents)
assert.equal(candidateDeveloperRawSeqCount + candidateDeveloperProjectionSeqCount, baselineDeveloperSeqCount)
assert.equal(baselineModelSelectionSeqCount, baselineDeepScan.rawModelSelectionEvents)
assert.equal(candidateModelSelectionProjectionSeqCount, projectedModelSelections)
assert.equal(candidateModelSelectionRawSeqCount + candidateModelSelectionProjectionSeqCount, baselineModelSelectionSeqCount)
assert.equal(candidateApprovalRawSeqCount + candidateApprovalProjectionSeqCount, baselineApprovalSeqCount)
assert.equal(candidateImageOffloadRawSeqCount + candidateImageOffloadProjectionSeqCount, baselineImageOffloadSeqCount)
assert.equal(candidateKnownMarkerRawCount + candidateKnownMarkerProjectionCount, baselineKnownMarkerCount)
const projectedApprovalRows = [...candidateDeepScan.schemaSequencesByFile.values()].reduce((sum, sequence) => sum + sequence.projectedApproval.length, 0)
const projectedImageRows = [...candidateDeepScan.schemaSequencesByFile.values()].reduce((sum, sequence) => sum + sequence.projectedImageOffload.length, 0)
const projectedKnownMarkerRows = [...candidateDeepScan.schemaSequencesByFile.values()].reduce((sum, sequence) => sum + sequence.projectedKnownMarker.length, 0)
assert.ok(baselineDeepScan.report.coverage.rawEvents >= projectedCompactionCalls)
assert.ok(baselineDeepScan.report.coverage.opaqueRawEvents >= projectedCompactionCalls + projectedDeveloperMessages + projectedModelSelections + projectedApprovalRows + projectedImageRows + projectedKnownMarkerRows)
assert.ok(baselineDeepScan.report.coverage.truncatedEvents >= baselineDeepScan.truncatedCompactionSummaryEvents + baselineDeepScan.truncatedDeveloperMessageEvents)
assert.equal(matchedProjectedDeveloperTruncations, baselineDeepScan.truncatedDeveloperMessageEvents)
const normalizedBaselineDeepCoverage = {
  ...baselineDeepV1.coverage,
  rawEvents: baselineDeepV1.coverage.rawEvents - projectedCompactionCalls,
  opaqueRawEvents: baselineDeepScan.report.coverage.opaqueRawEvents - projectedCompactionCalls - projectedDeveloperMessages - projectedModelSelections - projectedApprovalRows - projectedImageRows - projectedKnownMarkerRows,
  truncatedEvents: baselineDeepScan.report.coverage.truncatedEvents - baselineDeepScan.truncatedCompactionSummaryEvents - matchedProjectedDeveloperTruncations,
  sourceIntegrityIssues: baselineDeepScan.report.coverage.sourceIntegrityIssues,
  // Translate only raw/truncated warning categories whose counts changed under the
  // verified projections. Preserve every other baseline warning from the scan.
  warnings: [
    ...baselineDeepScan.report.coverage.warnings.filter((warning: string) => warning !== 'opaque_raw_events_present' && warning !== 'truncated_events_present'),
    ...(baselineDeepScan.report.coverage.opaqueRawEvents - projectedCompactionCalls - projectedDeveloperMessages - projectedModelSelections - projectedApprovalRows - projectedImageRows - projectedKnownMarkerRows > 0 ? ['opaque_raw_events_present'] : []),
    ...(baselineDeepScan.report.coverage.truncatedEvents - baselineDeepScan.truncatedCompactionSummaryEvents - matchedProjectedDeveloperTruncations > 0 ? ['truncated_events_present'] : []),
  ].sort(),
}
const baselineDeepV2 = { schemaVersion: 3, patterns: baselineDeepV1.patterns, coverage: normalizedBaselineDeepCoverage }
assert.equal(baselineDeepV2.coverage.full, baselineAllSessions.length)
assert.equal(baselineDeepV2.coverage.tail, 0)
assert.equal(candidateDeepV2.coverage.full, candidateAllSessions.length)
assert.equal(candidateDeepV2.coverage.tail, 0)
assert.deepEqual(baselineDeepV2.coverage, candidateDeepV2.coverage)
const fullReadComparison = compareReliabilitySnapshots(baselineDeepV2, candidateDeepV2, { sameSessionSet: true })
assert.equal(baselineDeepV2.coverage.opaqueRawEvents, 0)
assert.equal(candidateDeepV2.coverage.opaqueRawEvents, 0)
assert.equal(fullReadComparison.comparable, true)
assert.deepEqual(fullReadComparison.warnings, [])
assert.ok(fullReadComparison.patterns.length > 0)
assert.deepEqual(sourceState(baselineDiscovered), cohortState, 'cohort files changed during the two-version scan')
assert.deepEqual(sourceState(baselineAllSessions), fullState, 'full cohort files changed during the two-version scan')
assert.deepEqual(sourceState(candidateAllSessions), fullState, 'full cohort files changed during the two-version scan')

process.stdout.write(JSON.stringify({
  scope: 'local DSH logs read only; one fixed symlink cohort shared by both versions; temporary artifacts removed on exit',
  versions: { before: baselineCommit, after: candidateCommit },
  cohort: {
    sessions: COHORT_SIZE,
    baselineCoverage: { full: baselineV1.coverage.full, rawEvents: baselineV1.coverage.rawEvents, auditedOpaqueRawEvents: oldOpaqueRawEvents },
    candidateCoverage: { full: candidateV2.coverage.full, rawEvents: candidateV2.coverage.rawEvents, opaqueRawEvents: candidateV2.coverage.opaqueRawEvents },
    sameDiscoveredFileSet: true,
    sourceFilesUnchangedDuringScan: true,
  },
  schema: {
    directV1ToV2: { comparable: directComparison.comparable, warnings: directComparison.warnings },
    acceptanceProjection: 'baseline raw events were re-decoded with the pinned e001da8 adapter; compaction/prune additionally requires the documented current-surface span and immediately adjacent replacement relationship; only one-to-one schema-validated projections are normalized',
  },
  syntheticBoundaryRegression: {
    scenario: 'scheduled + started + allowlisted dsh-internal raw + EOF before agent activity',
    independentOracleOccurrences: syntheticOracleOccurrences,
    beforeFixOccurrences: syntheticBaselineOccurrences,
    afterFixOccurrences: syntheticCandidateOccurrences,
  },
  comparison: {
    comparable: comparison.comparable,
    warnings: comparison.warnings,
    summary: comparison.summary,
    patternsByKind: summarizeByKind(baselineV2.patterns, comparison),
    retryStartedNoActivity: {
      beforeOccurrences: occurrencesOfKind(baselineV2.patterns, 'retry_started_no_activity'),
      afterOccurrences: occurrencesOfKind(candidateV2.patterns, 'retry_started_no_activity'),
    },
  },
  fullDatasetDiagnosticOnly: {
    sessions: baselineFullV1.coverage.discovered,
    baselineCoverage: {
      full: baselineFullV1.coverage.full,
      tail: baselineFullV1.coverage.tail,
      rawEvents: fullOldRawEvents,
      auditedOpaqueRawEvents: fullOldOpaqueRawEvents,
      truncatedEvents: baselineFullV1.coverage.truncatedEvents,
      sourceIntegrityIssues: defaultSourceIntegrityIssues,
    },
    candidateCoverage: {
      full: candidateFullV2.coverage.full,
      tail: candidateFullV2.coverage.tail,
      rawEvents: candidateFullV2.coverage.rawEvents,
      opaqueRawEvents: candidateFullV2.coverage.opaqueRawEvents,
      truncatedEvents: candidateFullV2.coverage.truncatedEvents,
      sourceIntegrityIssues: candidateFullV2.coverage.sourceIntegrityIssues,
    },
    comparable: defaultPolicyComparison.comparable,
    warnings: defaultPolicyComparison.warnings,
    sourceFilesUnchangedDuringScan: true,
    summary: defaultPolicyComparison.summary,
    patternsByKind: summarizeByKind(baselineFullV2.patterns, defaultPolicyComparison),
    retryStartedNoActivity: {
      beforeOccurrences: occurrencesOfKind(baselineFullV2.patterns, 'retry_started_no_activity'),
      afterOccurrences: occurrencesOfKind(candidateFullV2.patterns, 'retry_started_no_activity'),
    },
    interpretation: 'baseline tail-policy and candidate full-read coverage differ; this policy transition is intentionally incomparable',
  },
  fullReadAcceptanceOnly: {
    sessions: baselineDeepV2.coverage.discovered,
    baselineCoverageAfterKnownProjection: baselineDeepV2.coverage,
    candidateCoverage: candidateDeepV2.coverage,
    validatedCompactionSummaryCallsProjected: projectedCompactionCalls,
    validatedDeveloperMessageMetadataProjected: projectedDeveloperMessages,
    validatedModelSelectionMetadataProjected: projectedModelSelections,
    validatedApprovalRowsProjected: projectedApprovalRows,
    validatedImageOffloadRowsProjected: projectedImageRows,
    validatedKnownMarkerRowsProjected: projectedKnownMarkerRows,
    matchedBaselineDeveloperMessageRaw: baselineDeepScan.rawDeveloperMessageEvents,
    removedBaselineDeveloperMessageTruncations: matchedProjectedDeveloperTruncations,
    comparable: fullReadComparison.comparable,
    warnings: fullReadComparison.warnings,
    summary: fullReadComparison.summary,
    patternsByKind: summarizeByKind(baselineDeepV2.patterns, fullReadComparison),
    retryStartedNoActivity: {
      beforeOccurrences: occurrencesOfKind(baselineDeepV2.patterns, 'retry_started_no_activity'),
      afterOccurrences: occurrencesOfKind(candidateDeepV2.patterns, 'retry_started_no_activity'),
    },
    interpretation: 'tail=0 after full decode; all opaque raw events have audited projections and the full-read comparator is comparable',
  },
}, null, 2) + '\n')
