import type { RetryRecord } from '../src/retry-diagnostics.ts'
import type { Event } from '../src/schema.ts'

export type ExpectedRetrySource = {
  run: string
  session: string
  type: 'llm/retry' | 'llm/retry-started'
  seq: number
  retryId?: string
  retry?: number
  turn?: number
  step?: number
}

export type ExpectedRetryEvidence = {
  run: string
  session: string
  runtime: 'dsh'
  type: string
  sourceSeq?: number
  recordType: string
  recordSourceSeq?: number
}

export type ExpectedRetryRecord = {
  run: string
  session: string
  retryId?: string
  retry?: number
  turn?: number
  step?: number
  status: RetryRecord['status']
  scheduled?: ExpectedRetryEvidence
  started?: ExpectedRetryEvidence
  activity?: ExpectedRetryEvidence
}

type RawRow = Record<string, unknown>
type ObjectValue = Record<string, unknown>

const object = (value: unknown): ObjectValue =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as ObjectValue : {}

const validInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

function normalizedKey(data: ObjectValue, key: string): string | number | undefined {
  const value = data[key]
  if (key === 'retryId') return typeof value === 'string' && value.length > 0 ? value : undefined
  return validInt(value) ? value : undefined
}

/** Preserve each raw retry row's exact merged owner and normalized retry identity. */
export function retrySourcesFromRawRows(run: string, session: string, rows: readonly RawRow[]): ExpectedRetrySource[] {
  const result: ExpectedRetrySource[] = []
  for (const row of rows) {
    const type = row['type']
    const seq = row['seq']
    if ((type !== 'llm/retry' && type !== 'llm/retry-started') || !validInt(seq)) continue
    const data = object(row['data'])
    const source: ExpectedRetrySource = { run, session, type, seq }
    const retryId = normalizedKey(data, 'retryId')
    const retry = normalizedKey(data, 'retry')
    const turn = normalizedKey(data, 'turn')
    const step = normalizedKey(data, 'step')
    if (typeof retryId === 'string') source.retryId = retryId
    if (typeof retry === 'number') source.retry = retry
    if (typeof turn === 'number') source.turn = turn
    if (typeof step === 'number') source.step = step
    result.push(source)
  }
  return result
}

/** Count raw retry evidence that is missing, duplicated, misowned, or mis-keyed after merge. */
export function countRetryMergeMismatches(expected: readonly ExpectedRetrySource[], events: readonly Event[]): number {
  let mismatches = 0
  for (const source of expected) {
    const retained = events.filter((event) => {
      if (event.kind !== 'llm.retry' || event.run !== source.run || event.session !== source.session) return false
      const eventData = object(event.data)
      const sourceData = object(eventData['source'])
      const expectedPhase = source.type === 'llm/retry' ? 'scheduled' : 'started'
      return sourceData['runtime'] === 'dsh' && sourceData['type'] === source.type &&
        sourceData['seq'] === source.seq && eventData['phase'] === expectedPhase
    })
    if (retained.length !== 1) {
      mismatches++
      continue
    }
    const eventData = object(retained[0]!.data)
    const sourceData = object(eventData['source'])
    if (eventData['retryId'] !== source.retryId || eventData['retry'] !== source.retry ||
        sourceData['turn'] !== source.turn || sourceData['step'] !== source.step) mismatches++
  }
  return mismatches
}

function evidenceFromRecord(
  evidence: RetryRecord['scheduled'] | RetryRecord['activity'],
  run: string,
  session: string,
): ExpectedRetryEvidence | undefined {
  if (!evidence) return undefined
  const out: ExpectedRetryEvidence = {
    run,
    session,
    runtime: 'dsh',
    type: evidence.type,
    recordType: evidence.type,
  }
  if (evidence.sourceSeq !== undefined) out.sourceSeq = evidence.sourceSeq
  if (evidence.sourceSeq !== undefined) out.recordSourceSeq = evidence.sourceSeq
  return out
}

/** Remap a direct-session query record to the session owner used in a merged parent view. */
export function expectedMergedRecord(record: RetryRecord, run: string, session: string): ExpectedRetryRecord {
  const out: ExpectedRetryRecord = { run, session, status: record.status }
  if (record.retryId !== undefined) out.retryId = record.retryId
  if (record.retry !== undefined) out.retry = record.retry
  if (record.turn !== undefined) out.turn = record.turn
  if (record.step !== undefined) out.step = record.step
  const scheduled = evidenceFromRecord(record.scheduled, run, session)
  const started = evidenceFromRecord(record.started, run, session)
  const activity = evidenceFromRecord(record.activity, run, session)
  if (scheduled) out.scheduled = scheduled
  if (started) out.started = started
  if (activity) out.activity = activity
  return out
}

function observedEvidence(
  evidence: RetryRecord['scheduled'] | RetryRecord['activity'],
  expectedKind: 'llm.retry' | 'llm.activity',
  events: readonly Event[],
): ExpectedRetryEvidence | undefined {
  if (!evidence) return undefined
  const event = events.find((candidate) => candidate.kind === expectedKind && candidate.seq === evidence.seq)
  const source = event ? object(event.data['source']) : {}
  return {
    run: event?.run ?? '',
    session: event?.session ?? '',
    runtime: source['runtime'] === 'dsh' ? 'dsh' : '' as 'dsh',
    type: typeof source['type'] === 'string' ? source['type'] : evidence.type,
    ...(validInt(source['seq']) ? { sourceSeq: source['seq'] } : {}),
    recordType: evidence.type,
    ...(evidence.sourceSeq !== undefined ? { recordSourceSeq: evidence.sourceSeq } : {}),
  }
}

function actualMergedRecord(record: RetryRecord, events: readonly Event[]): ExpectedRetryRecord {
  const out: ExpectedRetryRecord = { run: '', session: record.session, status: record.status }
  if (record.retryId !== undefined) out.retryId = record.retryId
  if (record.retry !== undefined) out.retry = record.retry
  if (record.turn !== undefined) out.turn = record.turn
  if (record.step !== undefined) out.step = record.step
  const scheduled = observedEvidence(record.scheduled, 'llm.retry', events)
  const started = observedEvidence(record.started, 'llm.retry', events)
  const activity = observedEvidence(record.activity, 'llm.activity', events)
  if (scheduled) out.scheduled = scheduled
  if (started) out.started = started
  if (activity) out.activity = activity
  out.run = scheduled?.run ?? started?.run ?? activity?.run ?? ''
  return out
}

function signature(record: ExpectedRetryRecord): string {
  const evidence = (value: ExpectedRetryEvidence | undefined): unknown => value
    ? [value.run, value.session, value.runtime, value.type, value.sourceSeq ?? null, value.recordType, value.recordSourceSeq ?? null]
    : null
  return JSON.stringify([
    record.session,
    record.run,
    record.retryId ?? null,
    record.retry ?? null,
    record.turn ?? null,
    record.step ?? null,
    record.status,
    evidence(record.scheduled),
    evidence(record.started),
    evidence(record.activity),
  ])
}

/** Compare complete record/key/status/phase-evidence multisets across direct and merged queries. */
export function countMergedRecordMismatches(
  expected: readonly ExpectedRetryRecord[],
  actual: readonly RetryRecord[],
  events: readonly Event[],
): number {
  const counts = (records: readonly ExpectedRetryRecord[]): Map<string, number> => {
    const out = new Map<string, number>()
    for (const record of records) out.set(signature(record), (out.get(signature(record)) ?? 0) + 1)
    return out
  }
  const expectedCounts = counts(expected)
  const actualCounts = counts(actual.map((record) => actualMergedRecord(record, events)))
  const keys = new Set([...expectedCounts.keys(), ...actualCounts.keys()])
  let mismatches = 0
  for (const key of keys) mismatches += Math.abs((expectedCounts.get(key) ?? 0) - (actualCounts.get(key) ?? 0))
  return mismatches
}
