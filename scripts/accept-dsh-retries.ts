import { createServer } from 'node:http'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { dshAdapter } from '../src/adapters/dsh.ts'
import { buildIndex } from '../src/projector.ts'
import { queryRetries, type RetryRecord } from '../src/retry-diagnostics.ts'
import { createRouter } from '../src/server.ts'
import { decodeSessionWithDiagnostics, FULL_LOAD_LIMIT } from '../src/session-source.ts'
import { defaultRoots, discoverAll, type SourceSession } from '../src/sources.ts'
import { readAllFrames } from '../src/live.ts'
import type { Draft, Event } from '../src/schema.ts'
import {
  countMergedRecordMismatches,
  countRetryMergeMismatches,
  expectedMergedRecord,
  retrySourcesFromRawRows,
} from './dsh-merge-oracle.ts'

type RawRow = Record<string, unknown>
type Phase = 'scheduled' | 'started'
type SourceEvidence = {
  session: string
  sourceSeq: number
  type: string
  turn?: number
  step?: number
  retryId?: string
  retry?: number
}
type NativeGroup = {
  key?: string
  session: string
  retryId?: string
  turn?: number
  step?: number
  retry?: number
  scheduled: SourceEvidence[]
  started: SourceEvidence[]
  activities: SourceEvidence[]
}

const OUTPUT = resolve('docs/acceptance/dsh-retry-diagnostics/local-sessions.json')
const DIFFERENCE_CHECKS = [
  'record_count', 'record_key_or_duplicate', 'scheduled_source_seq', 'started_source_seq',
  'retry_fields', 'status', 'activity_source_seq', 'activity_type', 'adapter_count.scheduled',
  'adapter_count.started', 'adapter_count.attempt', 'adapter_count.message', 'combined_record_count',
] as const
const ISSUE_COUNTERS = [
  'source.invalid_json', 'source.non_object_json', 'source.duplicate_seq',
  'oracle.incomplete_key', 'oracle.ambiguous_groups', 'oracle.started_only_groups',
  'adapter.retry_source_unmatched', 'adapter.activity_source_unmatched', 'adapter.missing_source_seq',
  'product.incomplete_key', 'parent_merge.decode_error', 'parent_merge.evidence_not_retained',
  'parent_merge.missing_session', 'parent_merge.cross_session_evidence',
  'parent_merge.record_mismatches',
  'real_http.no_candidate', 'real_http.decode_error', 'real_http.listen_error',
  'real_http.status_error', 'real_http.metadata_error', 'real_http.request_error',
] as const
const REAL_HTTP_DIFFERENCE_CHECKS = [
  'record_count', 'record_key', 'status', 'scheduled_source_seq', 'started_source_seq', 'activity_evidence',
] as const
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const validInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const COMPACTION_ENVELOPE_FIELDS = new Set(['type', 'seq', 'time', 'data', 'ignorable'])
const COMPACTION_DATA_FIELDS = new Set([
  'compactionId', 'sourceCommandId', 'summary', 'shadowedRange', 'shadowedSeqs', 'omittedSeqs',
  'toolResultLimits', 'shadowedTokenCount', 'provider', 'model', 'maxTokens', 'usage', 'rawOutput', 'llmStreamCall',
])
const COMPACTION_CONTENT_TYPES = new Set([
  'file', 'image', 'reasoning', 'text', 'tool-addition', 'tool-call', 'tool-removal',
])

// Independent source-side count for the reliability-only projection. Keep this
// strict so malformed or future schema rows remain raw coverage blockers.
function isCompactionSummaryModelCall(row: RawRow): boolean {
  if (row['type'] !== 'compaction/summary' || !validInt(row['seq'])) return false
  if (Object.keys(row).some((key) => !COMPACTION_ENVELOPE_FIELDS.has(key))) return false
  if (row['ignorable'] !== undefined && row['ignorable'] !== true) return false
  if (typeof row['time'] !== 'number' || !Number.isFinite(row['time']) || row['time'] < 0) return false

  const data = isObject(row['data']) ? row['data'] : {}
  if (Object.keys(data).some((key) => !COMPACTION_DATA_FIELDS.has(key))) return false
  const content = (value: unknown): boolean => Array.isArray(value) && value.every((raw) =>
    isObject(raw) && COMPACTION_CONTENT_TYPES.has(String(raw['type'] ?? '')),
  )
  if (
    typeof data['compactionId'] !== 'string' || data['compactionId'] === '' ||
    !content(data['summary']) || !content(data['rawOutput']) || data['llmStreamCall'] !== true ||
    typeof data['provider'] !== 'string' || data['provider'] === '' ||
    typeof data['model'] !== 'string' || data['model'] === '' ||
    !validInt(data['shadowedTokenCount']) || !Array.isArray(data['shadowedSeqs']) ||
    !data['shadowedSeqs'].every(validInt)
  ) return false
  if (data['sourceCommandId'] !== undefined && typeof data['sourceCommandId'] !== 'string') return false
  if (data['maxTokens'] !== undefined && !validInt(data['maxTokens'])) return false
  if (data['omittedSeqs'] !== undefined && (!Array.isArray(data['omittedSeqs']) || !data['omittedSeqs'].every(validInt))) return false

  const range = isObject(data['shadowedRange']) ? data['shadowedRange'] : {}
  const start = range['start']
  const end = range['end']
  if (
    Object.keys(range).some((key) => key !== 'start' && key !== 'end') ||
    !validInt(start) || !validInt(end) || start > end
  ) return false
  if (data['toolResultLimits'] !== undefined) {
    if (!isObject(data['toolResultLimits'])) return false
    const limits = data['toolResultLimits']
    const limitKeys = ['thresholdChars', 'headChars', 'tailChars']
    if (Object.keys(limits).some((key) => !limitKeys.includes(key)) || !limitKeys.every((key) => validInt(limits[key]))) return false
  }
  if (data['usage'] !== undefined) {
    if (!isObject(data['usage'])) return false
    const usage = data['usage']
    const usageKeys = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens', 'totalTokens']
    if (
      Object.keys(usage).some((key) => !usageKeys.includes(key)) ||
      !validInt(usage['inputTokens']) || !validInt(usage['outputTokens']) ||
      usageKeys.some((key) => usage[key] !== undefined && !validInt(usage[key]))
    ) return false
  }
  return true
}

function fieldType(value: unknown): string {
  if (value === undefined) return 'absent'
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

function nativeKey(session: string, row: RawRow): string | undefined {
  const data = isObject(row['data']) ? row['data'] : {}
  const retryId = data['retryId']
  const turn = data['turn']
  const step = data['step']
  const retry = data['retry']
  if (typeof retryId !== 'string' || retryId.length === 0) return undefined
  if (!validInt(turn) || !validInt(step) || !validInt(retry)) return undefined
  return JSON.stringify([session, retryId, turn, step, retry])
}

function sourceEvidence(session: string, row: RawRow): SourceEvidence | undefined {
  if (!validInt(row['seq'])) return undefined
  const data = isObject(row['data']) ? row['data'] : {}
  const evidence: SourceEvidence = { session, sourceSeq: row['seq'], type: String(row['type'] ?? '') }
  if (validInt(data['turn'])) evidence.turn = data['turn']
  if (validInt(data['step'])) evidence.step = data['step']
  if (typeof data['retryId'] === 'string' && data['retryId'] !== '') evidence.retryId = data['retryId']
  if (validInt(data['retry'])) evidence.retry = data['retry']
  return evidence
}

function rawEvidenceKey(session: string, type: string, seq: number): string {
  return JSON.stringify([session, type, seq])
}

function addToMap<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const values = map.get(key)
  if (values) values.push(value)
  else map.set(key, [value])
}

function makeEvent(draft: Draft, session: SourceSession, seq: number, lastT: number): Event {
  const t = typeof draft.t === 'number' ? Math.max(0, Math.round(draft.t)) : lastT
  const event: Event = {
    v: 1,
    seq,
    ...(typeof draft.sourceSeq === 'number' ? { sourceSeq: draft.sourceSeq } : {}),
    t,
    run: session.sessionId,
    session: draft.session ?? session.sessionId,
    agent: draft.agent ?? 'agent',
    kind: draft.kind,
    data: draft.data ?? {},
  }
  if (draft.call) event.call = draft.call
  return event
}

function failureEqual(left: unknown, right: unknown): boolean {
  if (!isObject(left) || !isObject(right)) return left === right
  const allowed = ['message', 'code', 'status'] as const
  const pick = (value: Record<string, unknown>): string => JSON.stringify(
    Object.fromEntries(allowed.filter((key) => value[key] !== undefined).map((key) => [key, value[key]])),
  )
  return pick(left) === pick(right)
}

function countRecordFieldMismatch(raw: RawRow, record: RetryRecord): number {
  const data = isObject(raw['data']) ? raw['data'] : {}
  let mismatches = 0
  for (const field of ['retryId', 'retry', 'maxRetries', 'provider', 'mode', 'policyKey', 'delayMs'] as const) {
    const rawValue = data[field]
    const productValue = record[field]
    if (rawValue === undefined && productValue === undefined) continue
    if (rawValue !== productValue) mismatches++
  }
  if (data['failure'] !== undefined || record.failure !== undefined) {
    if (!failureEqual(data['failure'], record.failure)) mismatches++
  }
  return mismatches
}

function bump(metrics: Record<string, number>, name: string, amount = 1): void {
  metrics[name] = (metrics[name] ?? 0) + amount
}

function analyzeSession(session: SourceSession, metrics: Record<string, number>): {
  rawRows: RawRow[]
  events: Event[]
  index: ReturnType<typeof buildIndex>
  groups: Map<string, NativeGroup>
  rawSeqKeys: Set<string>
} {
  const lines = readAllFrames(session.file)
  const sourceBefore = {
    scheduled: metrics['source.retry.scheduled'] ?? 0,
    started: metrics['source.retry.started'] ?? 0,
    attempt: metrics['source.activity.attempt'] ?? 0,
    message: metrics['source.activity.message'] ?? 0,
    compactionSummary: metrics['source.compaction.summary_model_calls'] ?? 0,
  }
  const adapterBefore = {
    scheduled: metrics['adapter.retry.scheduled'] ?? 0,
    started: metrics['adapter.retry.started'] ?? 0,
    attempt: metrics['adapter.activity.attempt'] ?? 0,
    message: metrics['adapter.activity.message'] ?? 0,
  }
  bump(metrics, 'source.records', lines.length)
  const rows: RawRow[] = []
  const eventsRaw: Event[] = []
  const adapter = dshAdapter.create({ session: session.sessionId, agent: 'agent', runtime: 'dsh' }, (draft) => {
    const seq = eventsRaw.length
    const previous = eventsRaw.at(-1)?.t ?? 0
    eventsRaw.push(makeEvent(draft, session, seq, previous))
  })
  const groups = new Map<string, NativeGroup>()
  const rawSeqKeys = new Set<string>()
  const rawSeqs = new Set<number>()

  for (const line of lines) {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      bump(metrics, 'source.invalid_json')
      continue
    }
    if (!isObject(parsed)) {
      bump(metrics, 'source.non_object_json')
      continue
    }
    const row = parsed as RawRow
    rows.push(row)
    const type = row['type']
    if (type === 'llm/retry' || type === 'llm/retry-started') {
      const phase: Phase = type === 'llm/retry' ? 'scheduled' : 'started'
      bump(metrics, `source.retry.${phase}`)
      const data = isObject(row['data']) ? row['data'] : {}
      for (const field of ['retryId', 'turn', 'step', 'retry', 'maxRetries', 'provider', 'mode', 'policyKey', 'delayMs', 'failure']) {
        bump(metrics, `source.retry_field.${field}.${fieldType(data[field])}`)
      }
      const evidence = sourceEvidence(session.sessionId, row)
      const key = nativeKey(session.sessionId, row)
      if (!key) {
        bump(metrics, 'oracle.incomplete_key')
      } else if (evidence) {
        let group = groups.get(key)
        if (!group) {
          group = {
            key,
            session: session.sessionId,
            ...(typeof data['retryId'] === 'string' ? { retryId: data['retryId'] } : {}),
            ...(validInt(data['turn']) ? { turn: data['turn'] } : {}),
            ...(validInt(data['step']) ? { step: data['step'] } : {}),
            ...(validInt(data['retry']) ? { retry: data['retry'] } : {}),
            scheduled: [],
            started: [],
            activities: [],
          }
          groups.set(key, group)
        }
        group[phase].push(evidence)
      }
    } else if (type === 'assistant/attempt' || type === 'assistant/message') {
      bump(metrics, type === 'assistant/attempt' ? 'source.activity.attempt' : 'source.activity.message')
      const evidence = sourceEvidence(session.sessionId, row)
      if (!evidence) continue
      const data = isObject(row['data']) ? row['data'] : {}
      if (!validInt(data['turn']) || !validInt(data['step'])) continue
      const key = JSON.stringify([session.sessionId, data['turn'], data['step']])
      addToMap(activityBySessionStep, key, evidence)
    } else if (isCompactionSummaryModelCall(row)) {
      bump(metrics, 'source.compaction.summary_model_calls')
      bump(metrics, `source.compaction.summary_model_calls.${session.size > FULL_LOAD_LIMIT ? 'tail' : 'full'}`)
    }
    if (type === 'subagent/catalog') bump(metrics, 'source.subagent_catalogs')
    if (validInt(row['seq'])) {
      const sourceKey = JSON.stringify([String(type ?? ''), row['seq']])
      rawSeqKeys.add(sourceKey)
      if (rawSeqs.has(row['seq'])) bump(metrics, 'source.duplicate_seq')
      rawSeqs.add(row['seq'])
    }
    adapter.onLine(line)
  }
  adapter.onEnd?.('done')

  for (const event of eventsRaw) {
    if (event.kind === 'llm.retry' || event.kind === 'llm.activity') {
      if (event.kind === 'llm.retry') {
        const phase = event.data['phase'] === 'started' ? 'started' : 'scheduled'
        bump(metrics, `adapter.retry.${phase}`)
      } else {
        const activity = event.data['activity'] === 'attempt' ? 'attempt' : 'message'
        bump(metrics, `adapter.activity.${activity}`)
      }
      const source = isObject(event.data['source']) ? event.data['source'] : {}
      if (validInt(source['seq'])) {
        const rawType = String(source['type'] ?? '')
        const rawSeq = source['seq']
        const key = JSON.stringify([rawType, rawSeq])
        if (event.kind === 'llm.retry') {
          if (!rawSeqKeys.has(key)) bump(metrics, 'adapter.retry_source_unmatched')
        } else {
          if (!rawSeqKeys.has(key)) bump(metrics, 'adapter.activity_source_unmatched')
        }
      } else {
        bump(metrics, 'adapter.missing_source_seq')
      }
    }
  }
  const expectedAdapterCounts = [
    ['scheduled', (metrics['source.retry.scheduled'] ?? 0) - sourceBefore.scheduled],
    ['started', (metrics['source.retry.started'] ?? 0) - sourceBefore.started],
    ['attempt', (metrics['source.activity.attempt'] ?? 0) - sourceBefore.attempt],
    [
      'message',
      (metrics['source.activity.message'] ?? 0) - sourceBefore.message +
        (metrics['source.compaction.summary_model_calls'] ?? 0) - sourceBefore.compactionSummary,
    ],
  ] as const
  for (const [phase, expected] of expectedAdapterCounts) {
    const adapterTotal = phase === 'scheduled' || phase === 'started'
      ? (metrics[`adapter.retry.${phase}`] ?? 0) - adapterBefore[phase]
      : (metrics[`adapter.activity.${phase}`] ?? 0) - adapterBefore[phase]
    if (adapterTotal !== expected) {
      bump(metrics, `difference.adapter_count.${phase}`)
    }
  }
  const index = buildIndex(eventsRaw, { run: session.sessionId, file: session.sessionId })
  return { rawRows: rows, events: eventsRaw, index, groups, rawSeqKeys }
}

const activityBySessionStep = new Map<string, SourceEvidence[]>()

function verifyQuery(groups: Map<string, NativeGroup>, index: ReturnType<typeof buildIndex>, metrics: Record<string, number>): void {
  for (const group of groups.values()) {
    group.activities = []
    if (group.scheduled.length !== 1 || group.started.length !== 1) continue
    const startedSeq = group.started[0]!.sourceSeq
    if (group.scheduled[0]!.sourceSeq >= startedSeq) continue
    const candidates = activityBySessionStep.get(JSON.stringify([group.session, group.turn, group.step])) ?? []
    const nextScheduled = [...groups.values()]
      .flatMap((candidate) => candidate.scheduled)
      .filter((candidate) => candidate.session === group.session && candidate.turn === group.turn && candidate.step === group.step && candidate.sourceSeq > startedSeq)
      .reduce((min, candidate) => Math.min(min, candidate.sourceSeq), Number.POSITIVE_INFINITY)
    const nextActivity = candidates
      .filter((candidate) => candidate.sourceSeq > startedSeq && candidate.sourceSeq < nextScheduled)
      .sort((left, right) => left.sourceSeq - right.sourceSeq)[0]
    if (nextActivity) group.activities.push(nextActivity)
  }
  const result = queryRetries(index.agg.retries)
  bump(metrics, 'product.retry_records', result.records.length)
  for (const record of result.records) bump(metrics, `product.status.${record.status}`)
  if (result.total !== groups.size || result.records.length !== groups.size) bump(metrics, 'difference.record_count')
  const productByKey = new Map<string, RetryRecord[]>()
  for (const record of result.records) {
    if (!record.retryId || !validInt(record.turn) || !validInt(record.step) || !validInt(record.retry)) {
      bump(metrics, 'product.incomplete_key')
      continue
    }
    const key = JSON.stringify([record.session, record.retryId, record.turn, record.step, record.retry])
    addToMap(productByKey, key, record)
  }

  for (const [key, group] of groups) {
    const records = productByKey.get(key) ?? []
    if (records.length !== 1) {
      bump(metrics, 'difference.record_key_or_duplicate')
      continue
    }
    const record = records[0]!
    const scheduled = group.scheduled.length === 1 ? group.scheduled[0] : undefined
    const started = group.started.length === 1 ? group.started[0] : undefined
    if (record.scheduled?.sourceSeq !== scheduled?.sourceSeq) bump(metrics, 'difference.scheduled_source_seq')
    if (record.started?.sourceSeq !== started?.sourceSeq) bump(metrics, 'difference.started_source_seq')
    if (record.scheduled) {
      const rawRow = group.scheduled.length === 1
        && validInt(record.scheduled.sourceSeq)
        ? rawRowForEvidence.get(rawEvidenceKey(group.session, 'llm/retry', record.scheduled.sourceSeq))
        : undefined
      if (rawRow && countRecordFieldMismatch(rawRow, record) > 0) bump(metrics, 'difference.retry_fields')
    }
    let expectedStatus: RetryRecord['status'] = 'incomplete'
    if (group.scheduled.length === 1 && group.started.length === 0) expectedStatus = 'scheduled'
    if (group.scheduled.length === 1 && group.started.length === 1 && group.scheduled[0]!.sourceSeq < group.started[0]!.sourceSeq) {
      expectedStatus = group.activities.length === 1 ? 'activity_observed' : 'started'
    }
    if (record.status !== expectedStatus) bump(metrics, 'difference.status')
    if (record.activity?.sourceSeq !== group.activities[0]?.sourceSeq) bump(metrics, 'difference.activity_source_seq')
    if (record.activity && group.activities[0] && record.activity.type !== group.activities[0].type) bump(metrics, 'difference.activity_type')
  }
}

const rawRowForEvidence = new Map<string, RawRow>()

function mergedChildSessions(
  parent: SourceSession,
  parentRows: readonly RawRow[],
  sessions: readonly SourceSession[],
): SourceSession[] {
  const projectDir = resolve(dirname(dirname(parent.file)))
  const seen = new Set<string>()
  const selected: SourceSession[] = []
  let merged = 0
  for (const row of parentRows) {
    if (row['type'] !== 'subagent/catalog') continue
    const data = isObject(row['data']) ? row['data'] : {}
    const childId = String(data['childId'] ?? '')
    if (childId === '' || seen.has(childId)) continue
    seen.add(childId)
    if (merged >= 8) break
    const childDir = resolve(join(projectDir, childId))
    const child = sessions.find((candidate) => candidate.runtime === 'dsh' &&
      candidate.project === parent.project && resolve(dirname(candidate.file)) === childDir)
    if (!child) continue
    try {
      if (decodeSessionWithDiagnostics(child, true, 1).events.length === 0) continue
    } catch {
      continue
    }
    selected.push(child)
    merged++
  }
  return selected
}

function verifyMergedParent(
  session: SourceSession,
  parentAnalysis: ReturnType<typeof analyzeSession>,
  sessions: readonly SourceSession[],
  perSession: ReadonlyMap<string, ReturnType<typeof analyzeSession>>,
  metrics: Record<string, number>,
): void {
  let decoded: ReturnType<typeof decodeSessionWithDiagnostics>
  try {
    decoded = decodeSessionWithDiagnostics(session, true)
  } catch {
    bump(metrics, 'parent_merge.decode_error')
    return
  }
  const children = mergedChildSessions(session, parentAnalysis.rawRows, sessions)
  const expectedRetrySources = [
    ...retrySourcesFromRawRows(session.sessionId, session.sessionId, parentAnalysis.rawRows),
    ...children.flatMap((child) => {
      const analysis = perSession.get(child.sessionId)
      return analysis ? retrySourcesFromRawRows(session.sessionId, `session-${child.sessionId}`, analysis.rawRows) : []
    }),
  ]
  const missingMergedEvidence = countRetryMergeMismatches(expectedRetrySources, decoded.events)
  if (missingMergedEvidence > 0) bump(metrics, 'parent_merge.evidence_not_retained', missingMergedEvidence)
  const retryEvents = decoded.events.filter((event) => event.kind === 'llm.retry')
  if (retryEvents.length > 0) bump(metrics, 'parent_merge.sessions_with_retry_events')
  const mergedIndex = buildIndex(decoded.events, { run: session.sessionId, file: session.sessionId })
  const result = queryRetries(mergedIndex.agg.retries)
  const expectedRecords = [
    ...[session, ...children].flatMap((directSession) => {
      const analysis = perSession.get(directSession.sessionId)
      if (!analysis) return []
      const owner = directSession === session ? session.sessionId : `session-${directSession.sessionId}`
      return queryRetries(analysis.index.agg.retries).records.map((record) => expectedMergedRecord(record, session.sessionId, owner))
    }),
  ]
  const recordMismatches = countMergedRecordMismatches(expectedRecords, result.records, decoded.events)
  if (recordMismatches > 0) bump(metrics, 'parent_merge.record_mismatches', recordMismatches)
  for (const record of result.records) {
    const entries: Array<[RetryRecord['scheduled'] | RetryRecord['activity'], 'llm.retry' | 'llm.activity', string?]> = [
      [record.scheduled, 'llm.retry', 'llm/retry'],
      [record.started, 'llm.retry', 'llm/retry-started'],
      [record.activity, 'llm.activity'],
    ]
    for (const [evidence, expectedKind, expectedType] of entries) {
      if (!evidence) continue
      bump(metrics, 'parent_merge.evidence_checked')
      if (expectedKind === 'llm.activity') bump(metrics, 'parent_merge.activity_evidence')
      if (!validInt(evidence.sourceSeq)) {
        bump(metrics, 'parent_merge.evidence_not_retained')
        continue
      }
      const matchingEvent = decoded.events.find((event) =>
        event.kind === expectedKind && event.seq === evidence.seq,
      )
      const source = matchingEvent && isObject(matchingEvent.data['source']) ? matchingEvent.data['source'] : {}
      if (!matchingEvent || source['type'] !== (expectedType ?? evidence.type) || source['seq'] !== evidence.sourceSeq) {
        bump(metrics, 'parent_merge.evidence_not_retained')
      }
      const sourceSession = matchingEvent?.session
      if (!sourceSession) {
        bump(metrics, 'parent_merge.missing_session')
        continue
      }
      const known = rawRowForEvidence.get(rawEvidenceKey(sourceSession, expectedType ?? evidence.type, evidence.sourceSeq))
      if (sourceSession !== record.session || !known) bump(metrics, 'parent_merge.cross_session_evidence')
    }
  }
  bump(metrics, 'parent_merge.records', result.records.length)
}

async function verifyRealHttp(
  sessions: SourceSession[],
  perSession: Map<string, ReturnType<typeof analyzeSession>>,
  metrics: Record<string, number>,
): Promise<void> {
  const candidate = sessions
    .map((session) => ({ session, analysis: perSession.get(session.sessionId)! }))
    .filter(({ analysis }) =>
      analysis.groups.size > 0 && analysis.groups.size <= 500 &&
      !analysis.rawRows.some((row) => row['type'] === 'subagent/catalog') &&
      queryRetries(analysis.index.agg.retries).records.some((record) => record.status === 'activity_observed'),
    )
    .sort((left, right) => left.analysis.groups.size - right.analysis.groups.size)[0]
  if (!candidate) {
    bump(metrics, 'real_http.no_candidate')
    return
  }

  let expectedIndex: ReturnType<typeof buildIndex>
  try {
    const decoded = decodeSessionWithDiagnostics(candidate.session, true)
    expectedIndex = buildIndex(decoded.events, { run: candidate.session.sessionId, file: candidate.session.sessionId })
  } catch {
    bump(metrics, 'real_http.decode_error')
    return
  }
  const expected = queryRetries(expectedIndex.agg.retries, { at: expectedIndex.duration, limit: 500 })
  bump(metrics, 'real_http.expected_records', expected.records.length)

  const router = createRouter({ file: candidate.session.file })
  const server = createServer(router.handle)
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', resolveListen)
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    bump(metrics, 'real_http.listen_error')
    return
  }

  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/retries?full=1&limit=500`, {
      signal: AbortSignal.timeout(120_000),
    })
    bump(metrics, response.status === 200 ? 'real_http.status_200' : 'real_http.status_error')
    if (response.status !== 200) return
    const payload = await response.json() as {
      total?: number
      records?: RetryRecord[]
      coverage?: string
      loading?: boolean
    }
    const records = payload.records ?? []
    bump(metrics, payload.coverage === 'full' && payload.loading === false ? 'real_http.full_ready' : 'real_http.metadata_error')
    bump(metrics, 'real_http.returned_records', records.length)
    bump(metrics, 'real_http.activity_observed', records.filter((record) => record.status === 'activity_observed').length)
    if (payload.total !== expected.total || records.length !== expected.records.length) {
      bump(metrics, 'real_http.difference.record_count')
    }
    const expectedByKey = new Map(expected.records.map((record) => [JSON.stringify([
      record.session, record.retryId, record.turn, record.step, record.retry,
    ]), record]))
    for (const record of records) {
      const key = JSON.stringify([record.session, record.retryId, record.turn, record.step, record.retry])
      const known = expectedByKey.get(key)
      if (!known) {
        bump(metrics, 'real_http.difference.record_key')
        continue
      }
      if (record.status !== known.status) bump(metrics, 'real_http.difference.status')
      if (record.scheduled?.sourceSeq !== known.scheduled?.sourceSeq) bump(metrics, 'real_http.difference.scheduled_source_seq')
      if (record.started?.sourceSeq !== known.started?.sourceSeq) bump(metrics, 'real_http.difference.started_source_seq')
      if (record.activity?.sourceSeq !== known.activity?.sourceSeq || record.activity?.type !== known.activity?.type) {
        bump(metrics, 'real_http.difference.activity_evidence')
      }
    }
  } catch {
    bump(metrics, 'real_http.request_error')
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
  }
}

function sortedMetrics(input: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(input).sort(([left], [right]) => left.localeCompare(right)))
}

async function run(): Promise<void> {
  const issueKeys = [
    ...ISSUE_COUNTERS,
    ...DIFFERENCE_CHECKS.flatMap((name) => [`difference.${name}`, `combined.difference.${name}`]),
    ...REAL_HTTP_DIFFERENCE_CHECKS.map((name) => `real_http.difference.${name}`),
  ]
  const metrics: Record<string, number> = Object.fromEntries(issueKeys.map((key) => [key, 0]))
  const sessions = discoverAll(defaultRoots()).filter((session) => session.runtime === 'dsh')
  bump(metrics, 'source.sessions', sessions.length)
  const perSession = new Map<string, ReturnType<typeof analyzeSession>>()
  const allEvents: Event[] = []
  const allGroups = new Map<string, NativeGroup>()
  for (const session of sessions) {
    const analysis = analyzeSession(session, metrics)
    if (analysis.groups.size > 0) bump(metrics, 'source.sessions_with_retry')
    allEvents.push(...analysis.events)
    for (const [key, group] of analysis.groups) allGroups.set(key, group)
    for (const row of analysis.rawRows) {
      const evidence = sourceEvidence(session.sessionId, row)
      if (evidence) {
        rawRowForEvidence.set(rawEvidenceKey(session.sessionId, evidence.type, evidence.sourceSeq), row)
        rawRowForEvidence.set(rawEvidenceKey(`session-${session.sessionId}`, evidence.type, evidence.sourceSeq), row)
      }
    }
    perSession.set(session.sessionId, analysis)
    verifyQuery(analysis.groups, analysis.index, metrics)
  }

  for (const group of allGroups.values()) {
    if (group.scheduled.length === 1 && group.started.length === 1) bump(metrics, 'oracle.paired_groups')
    else if (group.scheduled.length === 1 && group.started.length === 0) bump(metrics, 'oracle.scheduled_only_groups')
    else if (group.started.length === 1 && group.scheduled.length === 0) bump(metrics, 'oracle.started_only_groups')
    else bump(metrics, 'oracle.ambiguous_groups')
  }
  const combinedIndex = buildIndex(allEvents, { run: 'combined-dsh-acceptance', file: 'combined-dsh-acceptance' })
  const combinedMetrics: Record<string, number> = {}
  verifyQuery(allGroups, combinedIndex, combinedMetrics)
  for (const [key, value] of Object.entries(combinedMetrics)) {
    if (key.startsWith('difference.')) bump(metrics, `combined.${key}`, value)
  }
  const queryDurations: number[] = []
  let combinedTotal = 0
  for (let i = 0; i < 3; i++) {
    const start = performance.now()
    const result = queryRetries(combinedIndex.agg.retries)
    queryDurations.push(performance.now() - start)
    combinedTotal = result.total
  }
  if (combinedTotal !== allGroups.size) bump(metrics, 'difference.combined_record_count')
  queryDurations.sort((left, right) => left - right)
  const queryTimingMs = {
    runs: queryDurations.length,
    p50: Number(queryDurations[1]!.toFixed(3)),
    p95: Number(queryDurations[2]!.toFixed(3)),
  }

  for (const session of sessions) {
    const analysis = perSession.get(session.sessionId)!
    if (analysis.rawRows.some((row) => row['type'] === 'subagent/catalog')) {
      verifyMergedParent(session, analysis, sessions, perSession, metrics)
    }
  }
  await verifyRealHttp(sessions, perSession, metrics)

  const sorted = sortedMetrics(metrics)
  const issueNames = new Set<string>([
    ...ISSUE_COUNTERS,
    ...DIFFERENCE_CHECKS.flatMap((name) => [`difference.${name}`, `combined.difference.${name}`]),
    ...REAL_HTTP_DIFFERENCE_CHECKS.map((name) => `real_http.difference.${name}`),
  ])
  const issues = Object.fromEntries(Object.entries(sorted).filter(([key, value]) => issueNames.has(key) && value !== 0))

  const report = {
    scope: 'default DSH session roots; source files read only',
    metrics: sorted,
    queryTimingMs,
    issues,
  }
  mkdirSync(dirname(OUTPUT), { recursive: true })
  writeFileSync(OUTPUT, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  if (Object.keys(issues).length > 0) process.exitCode = 1
}

void run().catch(() => {
  process.stderr.write('DSH acceptance failed in an unclassified stage. No source details were retained.\n')
  process.exitCode = 1
})
