/** Cross-version local acceptance against a fixed, private real-DSH cohort. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { compareReliabilitySnapshots, toReliabilitySnapshot } from '../src/reliability-snapshot.ts'
import type { Event } from '../src/schema.ts'
import { decodeSessionWithDiagnostics, FULL_LOAD_LIMIT } from '../src/session-source.ts'
import { defaultRoots, discoverAll } from '../src/sources.ts'

const BASELINE_REF = 'e001da8'
const COHORT_SIZE = 15
const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const CANDIDATE_SOURCE_PATHS = [
  'src/adapters/dsh.ts',
  'src/reliability.ts',
  'src/reliability-command.ts',
  'src/reliability-snapshot.ts',
  'src/session-source.ts',
  'src/sources.ts',
  'web/reliability-comparison.js',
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
    return { file, size: stat.size, mtimeMs: stat.mtimeMs }
  }).sort((a, b) => a.file.localeCompare(b.file))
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
  const opaqueRawEvents = decoded.events.filter((event) => event.kind === 'raw' && event.data['stream'] !== 'dsh-internal').length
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
assert.equal(candidateV2.schemaVersion, 2)
assert.equal(baselineV1.coverage.discovered, COHORT_SIZE)
assert.equal(candidateV2.coverage.discovered, COHORT_SIZE)
assert.equal(baselineV1.coverage.full, COHORT_SIZE)
assert.equal(candidateV2.coverage.full, COHORT_SIZE)

let oldRawEvents = 0
let oldOpaqueRawEvents = 0
for (const session of baselineDiscovered) {
  const decoded = baselineDecoder.decodeSessionWithDiagnostics(session, false, 1)
  oldRawEvents += decoded.diagnostics.rawEvents
  oldOpaqueRawEvents += decoded.events.filter((event: { kind: string; data: Record<string, unknown> }) => event.kind === 'raw' && event.data['stream'] !== 'dsh-internal').length
  assert.equal(decoded.diagnostics.truncatedEvents, 0)
  assert.equal(decoded.diagnostics.issues.length, 0)
}
assert.equal(oldRawEvents, baselineV1.coverage.rawEvents)
assert.equal(oldOpaqueRawEvents, 0)
assert.equal(candidateV2.coverage.rawEvents, oldRawEvents)
assert.equal(candidateV2.coverage.opaqueRawEvents, 0)

// Schema v1 is deliberately rejected by the product comparator. For this acceptance-only
// comparison, lift the old snapshot using opaque counts re-read by the old version's own decoder.
const directComparison = compareReliabilitySnapshots(baselineV1, candidateV2, { sameSessionSet: true })
assert.ok(directComparison.warnings.includes('invalid_before_snapshot'))
const baselineV2 = {
  schemaVersion: 2,
  patterns: baselineV1.patterns,
  coverage: {
    ...baselineV1.coverage,
    opaqueRawEvents: oldOpaqueRawEvents,
    warnings: baselineV1.coverage.warnings.flatMap((warning: string) => {
      if (warning !== 'raw_events_present') return [warning]
      return oldOpaqueRawEvents === 0 ? [] : ['opaque_raw_events_present']
    }),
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
let fullOldRawEvents = 0
let fullOldOpaqueRawEvents = 0
for (const session of baselineAllSessions) {
  const decoded = baselineDecoder.decodeSessionWithDiagnostics(session, false, 1)
  fullOldRawEvents += decoded.diagnostics.rawEvents
  fullOldOpaqueRawEvents += decoded.events.filter((event: { kind: string; data: Record<string, unknown> }) => event.kind === 'raw' && event.data['stream'] !== 'dsh-internal').length
}
assert.equal(fullOldRawEvents, baselineFullV1.coverage.rawEvents)
const baselineFullV2 = {
  schemaVersion: 2,
  patterns: baselineFullV1.patterns,
  coverage: {
    ...baselineFullV1.coverage,
    opaqueRawEvents: fullOldOpaqueRawEvents,
    warnings: baselineFullV1.coverage.warnings.flatMap((warning: string) => {
      if (warning !== 'raw_events_present') return [warning]
      return fullOldOpaqueRawEvents === 0 ? [] : ['opaque_raw_events_present']
    }),
  },
}
const fullDiagnosticComparison = compareReliabilitySnapshots(baselineFullV2, candidateFullV2, { sameSessionSet: true })
assert.equal(fullDiagnosticComparison.comparable, false)
assert.ok(fullDiagnosticComparison.warnings.includes('coverage_incomplete'))
assert.ok(fullDiagnosticComparison.patterns.length > 0)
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
    acceptanceProjection: 'old v1 raw events were re-decoded by the e001da8 adapter; dsh-internal markers were audited before adding opaqueRawEvents',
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
    },
    candidateCoverage: {
      full: candidateFullV2.coverage.full,
      tail: candidateFullV2.coverage.tail,
      rawEvents: candidateFullV2.coverage.rawEvents,
      opaqueRawEvents: candidateFullV2.coverage.opaqueRawEvents,
      truncatedEvents: candidateFullV2.coverage.truncatedEvents,
    },
    comparable: fullDiagnosticComparison.comparable,
    warnings: fullDiagnosticComparison.warnings,
    sourceFilesUnchangedDuringScan: true,
    summary: fullDiagnosticComparison.summary,
    patternsByKind: summarizeByKind(baselineFullV2.patterns, fullDiagnosticComparison),
    retryStartedNoActivity: {
      beforeOccurrences: occurrencesOfKind(baselineFullV2.patterns, 'retry_started_no_activity'),
      afterOccurrences: occurrencesOfKind(candidateFullV2.patterns, 'retry_started_no_activity'),
    },
    interpretation: 'pattern deltas are diagnostic only because the full real-log cohort has incomplete coverage',
  },
}, null, 2) + '\n')
