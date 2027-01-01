/**
 * 本机可靠性模式：只聚合可观察的结构化信号，不读取或返回正文。
 */

import { createHash } from 'node:crypto'
import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import type { Diagnostics } from './diagnostics.ts'
import { decodeSessionWithDiagnostics, FULL_LOAD_LIMIT } from './session-source.ts'
import { isOpaqueRawEvent, type Event } from './schema.ts'
import { createRetryIndex, feedRetryEvent, queryRetries } from './retry-diagnostics.ts'
import { defaultRoots, discoverAll, type Roots, type RuntimeId, type SourceSession } from './sources.ts'
import { normalizedTool, normalizedProvider, normalizedFailureCode, normalizedFailureStatus } from '../web/reliability-labels.js'

export type ReliabilityKind = 'tool_failure' | 'tool_unknown' | 'retry_incomplete' | 'retry_started_no_activity'
export type ReliabilityDimensions = {
  tool?: string
  provider?: string
  failureCode?: string
  failureStatus?: number | 'other'
  retryIssue?: 'missing_phase' | 'duplicate_phase' | 'phase_mismatch' | 'invalid_sequence' | 'invalid_metadata' | 'other'
}

export type ReliabilityEvidence = {
  runtime: RuntimeId
  sessionId: string
  file: string
  kind: string
  seq: number
  sourceSeq?: number
  observedThroughSeq?: number
  provisional?: boolean
}

export type ReliabilityPattern = {
  fingerprint: string
  kind: ReliabilityKind
  runtime: RuntimeId
  dimensions: ReliabilityDimensions
  occurrenceCount: number
  sessionCount: number
  repeated: boolean
  evidence: ReliabilityEvidence[]
}

export type ReliabilityCoverage = {
  discovered: number
  scanned: number
  skipped: number
  partial: number
  unscanned: number
  full: number
  tail: number
  /** All raw events retained by the decoder, including known DSH internal telemetry. */
  rawEvents: number
  /** Raw events whose meaning is unknown to the adapter; known dsh-internal markers are excluded. */
  opaqueRawEvents: number
  truncatedEvents: number
  decoderIssues: number
  /** DSH full reads that did not consume one stable, clean file from byte zero. */
  sourceIntegrityIssues: number
  warnings: string[]
}

export type ReliabilityReport = { patterns: ReliabilityPattern[]; coverage: ReliabilityCoverage }

export type ReliabilitySessionInput = {
  runtime: RuntimeId
  sessionId: string
  file: string
  events: readonly Event[]
  partial: boolean
  diagnostics?: Pick<Diagnostics, 'rawEvents' | 'truncatedEvents' | 'issues'>
}

export type ReliabilityScanOptions = {
  roots?: Roots
  runtime?: RuntimeId
  limit?: number
  evidenceLimit?: number
}

type Classification = { kind: ReliabilityKind; dimensions: ReliabilityDimensions }
type MutablePattern = {
  fingerprint: string
  kind: ReliabilityKind
  runtime: RuntimeId
  dimensions: ReliabilityDimensions
  occurrences: Set<string>
  sessions: Set<string>
  evidence: ReliabilityEvidence[]
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function structuredFailure(data: Record<string, unknown>): { code?: string; status?: number | 'other' } {
  const failure = object(data['failure'])
  const code = normalizedFailureCode(data['code'] ?? failure['code'])
  const status = normalizedFailureStatus(data['status'] ?? failure['status'])
  return { ...(code === undefined ? {} : { code }), ...(status === undefined ? {} : { status }) }
}

function failureDimensions(data: Record<string, unknown>): ReliabilityDimensions {
  const failure = structuredFailure(data)
  return {
    ...(failure.code === undefined ? {} : { failureCode: failure.code }),
    ...(failure.status === undefined ? {} : { failureStatus: failure.status }),
  }
}

export function classifyToolResult(event: Event, runtime: RuntimeId, tool: unknown): Classification | undefined {
  if (event.kind !== 'tool.result') return undefined
  const ok = event.data['ok']
  if (ok === true) return undefined
  const dimensions: ReliabilityDimensions = { tool: normalizedTool(tool) ?? 'other' }
  if (ok === false) {
    Object.assign(dimensions, failureDimensions(event.data))
    return { kind: 'tool_failure', dimensions }
  }
  return { kind: 'tool_unknown', dimensions }
}

function retryIssue(issues: string[]): ReliabilityDimensions['retryIssue'] {
  if (issues.some((issue) => issue.startsWith('duplicate '))) return 'duplicate_phase'
  if (issues.includes('started without scheduled phase')) return 'missing_phase'
  if (issues.some((issue) => issue.includes('source sequence'))) return 'invalid_sequence'
  if (issues.some((issue) => issue.includes('mismatch'))) return 'phase_mismatch'
  if (issues.some((issue) => issue.startsWith('missing '))) return 'invalid_metadata'
  return 'other'
}

function retryDimensions(record: ReturnType<typeof queryRetries>['records'][number]): ReliabilityDimensions {
  const out: ReliabilityDimensions = {}
  const provider = normalizedProvider(record.provider)
  if (provider !== undefined) out.provider = provider
  Object.assign(out, failureDimensions({ failure: record.failure }))
  return out
}

function digest(kind: ReliabilityKind, runtime: RuntimeId, dimensions: ReliabilityDimensions): string {
  const input = JSON.stringify({ kind, runtime, dimensions })
  return `rp-${createHash('sha256').update(input).digest('hex').slice(0, 32)}`
}

function addObservation(
  patterns: Map<string, MutablePattern>,
  input: ReliabilitySessionInput,
  classification: Classification,
  occurrenceId: string,
  evidence: ReliabilityEvidence,
): void {
  const fingerprint = digest(classification.kind, input.runtime, classification.dimensions)
  let pattern = patterns.get(fingerprint)
  if (!pattern) {
    pattern = {
      fingerprint,
      kind: classification.kind,
      runtime: input.runtime,
      dimensions: classification.dimensions,
      occurrences: new Set(),
      sessions: new Set(),
      evidence: [],
    }
    patterns.set(fingerprint, pattern)
  }
  const owner = `${input.runtime}\0${input.file}`
  const occurrence = `${owner}\0${occurrenceId}`
  if (pattern.occurrences.has(occurrence)) return
  pattern.occurrences.add(occurrence)
  pattern.sessions.add(owner)
  pattern.evidence.push(evidence)
}

function evidenceFor(input: ReliabilitySessionInput, event: Event, kind = event.kind): ReliabilityEvidence {
  const evidence: ReliabilityEvidence = {
    runtime: input.runtime,
    sessionId: input.sessionId,
    file: input.file,
    kind,
    seq: event.seq,
  }
  if (typeof event.sourceSeq === 'number' && Number.isSafeInteger(event.sourceSeq) && event.sourceSeq >= 0) evidence.sourceSeq = event.sourceSeq
  return evidence
}

/** Analyze a single source file so DSH parent/child files can never cross-pair retry phases. */
export function analyzeReliabilitySession(input: ReliabilitySessionInput): ReliabilityPattern[] {
  const patterns = new Map<string, MutablePattern>()
  const toolNames = new Map<string, string>()
  for (const event of input.events) {
    if (event.kind === 'tool.call' && event.call) {
      const name = normalizedTool(event.data['tool'])
      if (name) toolNames.set(event.call, name)
      continue
    }
    if (event.kind !== 'tool.result') continue
    const result = classifyToolResult(event, input.runtime, event.data['tool'] ?? (event.call ? toolNames.get(event.call) : undefined))
    if (!result) continue
    addObservation(patterns, input, result, `tool:${event.seq}`, evidenceFor(input, event))
  }

  if (input.runtime === 'dsh') {
    const index = createRetryIndex()
    for (const event of input.events) feedRetryEvent(index, event)
    const retries = queryRetries(index).records
    const maxSeq = input.events.reduce((max, event) => Math.max(max, event.seq), -1)
    for (const record of retries) {
      const source = record.started ?? record.scheduled
      if (!source) continue
      const original = input.events.find((event) => event.seq === source.seq)
      if (!original) continue
      if (record.status === 'incomplete') {
        // A tail beginning in the middle of a retry cannot prove that its other phase is missing.
        if (input.partial && !(record.scheduled && record.started)) continue
        const dimensions = retryDimensions(record)
        dimensions.retryIssue = retryIssue(record.issues)
        addObservation(patterns, input, { kind: 'retry_incomplete', dimensions }, `retry:${record.id}:incomplete`, evidenceFor(input, original))
        continue
      }
      if (record.status !== 'started' || input.partial || !record.scheduled || !record.started) continue
      // Unknown/truncated rows after the start could hide an activity observation.
      if (input.events.some((event) => event.seq > record.started!.seq && isOpaqueRawEvent(event, input.runtime))) continue
      if ((input.diagnostics?.truncatedEvents ?? 0) > 0) continue
      if ((input.diagnostics?.issues.length ?? 0) > 0) continue
      const dimensions = retryDimensions(record)
      const evidence = evidenceFor(input, original)
      evidence.observedThroughSeq = maxSeq
      evidence.provisional = true
      addObservation(patterns, input, { kind: 'retry_started_no_activity', dimensions }, `retry:${record.id}:no-activity`, evidence)
    }
  }

  return [...patterns.values()].map((pattern) => ({
    fingerprint: pattern.fingerprint,
    kind: pattern.kind,
    runtime: pattern.runtime,
    dimensions: pattern.dimensions,
    occurrenceCount: pattern.occurrences.size,
    sessionCount: pattern.sessions.size,
    repeated: pattern.sessions.size >= 2,
    evidence: pattern.evidence,
  }))
}

function safeLimit(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback
  return Math.max(1, Math.min(max, Math.floor(value)))
}

function evidenceCompare(a: ReliabilityEvidence, b: ReliabilityEvidence): number {
  return a.runtime.localeCompare(b.runtime) || a.sessionId.localeCompare(b.sessionId) || a.file.localeCompare(b.file) || a.seq - b.seq
}

function readableSource(session: SourceSession): boolean {
  const fd = openSync(session.file, 'r')
  try {
    if (!fstatSync(fd).isFile()) return false
    if (session.format !== 'zstd-jsonl' || session.size === 0) return true
    const prefix = Buffer.alloc(4)
    return readSync(fd, prefix, 0, prefix.length, 0) === prefix.length && prefix.equals(Buffer.from([0x28, 0xb5, 0x2f, 0xfd]))
  } finally {
    closeSync(fd)
  }
}

export function scanReliability(options: ReliabilityScanOptions = {}): ReliabilityReport {
  const roots = options.roots ?? defaultRoots()
  const all = discoverAll(roots).filter((session) => options.runtime === undefined || session.runtime === options.runtime)
  const limit = safeLimit(options.limit, 500, 500)
  const evidenceLimit = Math.min(12, Math.max(1, safeLimit(options.evidenceLimit, 12, 12)))
  const selected = all.slice(0, limit)
  const aggregate = new Map<string, MutablePattern>()
  const coverage: ReliabilityCoverage = {
    discovered: all.length,
    scanned: 0,
    skipped: 0,
    partial: 0,
    unscanned: Math.max(0, all.length - selected.length),
    full: 0,
    tail: 0,
    rawEvents: 0,
    opaqueRawEvents: 0,
    truncatedEvents: 0,
    decoderIssues: 0,
    sourceIntegrityIssues: 0,
    warnings: [],
  }

  for (const session of selected) {
    try {
      if (!readableSource(session)) {
        coverage.skipped++
        continue
      }
      const fullRead = session.runtime === 'dsh'
      const decoded = decodeSessionWithDiagnostics(session, fullRead, 1)
      const partial = !fullRead && session.size > FULL_LOAD_LIMIT
      coverage.scanned++
      if (partial) {
        coverage.partial++
        coverage.tail++
      } else {
        coverage.full++
      }
      coverage.rawEvents += decoded.diagnostics.rawEvents
      coverage.opaqueRawEvents += decoded.events.filter((event) => isOpaqueRawEvent(event, session.runtime)).length
      coverage.truncatedEvents += decoded.diagnostics.truncatedEvents
      coverage.decoderIssues += decoded.diagnostics.issues.length
      if (session.runtime === 'dsh' && !partial && decoded.sourceIntegrity?.complete !== true) coverage.sourceIntegrityIssues++
      const input: ReliabilitySessionInput = {
        runtime: session.runtime,
        sessionId: session.sessionId,
        file: session.file,
        events: decoded.events,
        partial,
        diagnostics: decoded.diagnostics,
      }
      for (const local of analyzeReliabilitySession(input)) {
        let target = aggregate.get(local.fingerprint)
        if (!target) {
          target = {
            fingerprint: local.fingerprint,
            kind: local.kind,
            runtime: local.runtime,
            dimensions: local.dimensions,
            occurrences: new Set(),
            sessions: new Set(),
            evidence: [],
          }
          aggregate.set(local.fingerprint, target)
        }
        const owner = `${session.runtime}\0${session.file}`
        for (let i = 0; i < local.occurrenceCount; i++) target.occurrences.add(`${owner}\0${local.fingerprint}\0${i}`)
        if (local.sessionCount > 0) target.sessions.add(owner)
        target.evidence.push(...local.evidence)
      }
    } catch {
      coverage.skipped++
    }
  }

  if (coverage.partial > 0) coverage.warnings.push('partial_tail_unread_head')
  if (coverage.skipped > 0) coverage.warnings.push('some_sessions_unreadable')
  if (coverage.unscanned > 0) coverage.warnings.push('session_limit_reached')
  if (coverage.opaqueRawEvents > 0) coverage.warnings.push('opaque_raw_events_present')
  if (coverage.truncatedEvents > 0) coverage.warnings.push('truncated_events_present')
  if (coverage.decoderIssues > 0) coverage.warnings.push('decoder_issues_present')
  if (coverage.sourceIntegrityIssues > 0) coverage.warnings.push('source_integrity_incomplete')

  const result = [...aggregate.values()].map((pattern): ReliabilityPattern => ({
    fingerprint: pattern.fingerprint,
    kind: pattern.kind,
    runtime: pattern.runtime,
    dimensions: pattern.dimensions,
    occurrenceCount: pattern.occurrences.size,
    sessionCount: pattern.sessions.size,
    repeated: pattern.sessions.size >= 2,
    evidence: pattern.evidence.sort(evidenceCompare).slice(0, evidenceLimit),
  }))
  result.sort((a, b) => Number(b.repeated) - Number(a.repeated) || b.sessionCount - a.sessionCount || b.occurrenceCount - a.occurrenceCount || a.fingerprint.localeCompare(b.fingerprint))
  return { patterns: result, coverage }
}
