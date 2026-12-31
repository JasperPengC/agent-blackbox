/** Read-only, anonymous audit of DSH raw coverage and truncated-frame matches. */
import assert from 'node:assert/strict'
import { readAllFrames } from '../src/live.ts'
import { decodeSessionWithDiagnostics, FULL_LOAD_LIMIT } from '../src/session-source.ts'
import { defaultRoots, discoverAll } from '../src/sources.ts'

function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function sourceType(line: unknown): string {
  if (typeof line !== 'string') return '<unparsed>'
  try {
    const event = JSON.parse(line) as unknown
    const type = object(event)['type']
    return typeof type === 'string' ? type : '<unparsed>'
  } catch {
    return '<unparsed>'
  }
}

const sessions = discoverAll(defaultRoots()).filter((session) => session.runtime === 'dsh')
const counts = new Map<string, number>()
let full = 0
let tail = 0
let rawEvents = 0
let opaqueRawEvents = 0
let truncatedEvents = 0
let matchedTruncatedFrames = 0
let unmatchedTruncatedFrames = 0
let projectedCompactionSummaryCalls = 0
let projectedCompactionSummaryCallsFull = 0
let projectedCompactionSummaryCallsTail = 0

for (const session of sessions) {
  const decoded = decodeSessionWithDiagnostics(session, false, 1)
  const isTail = decoded.events.length > 0 && session.size > FULL_LOAD_LIMIT
  if (isTail) tail++
  else full++
  rawEvents += decoded.diagnostics.rawEvents
  const projectedForSession = decoded.events.filter((event) =>
    event.kind === 'llm.activity' && object(event.data['source'])['type'] === 'compaction/summary',
  ).length
  projectedCompactionSummaryCalls += projectedForSession
  if (isTail) projectedCompactionSummaryCallsTail += projectedForSession
  else projectedCompactionSummaryCallsFull += projectedForSession

  const opaque = decoded.events.filter((event) =>
    event.kind === 'raw' && event.data['stream'] !== 'dsh-internal',
  )
  opaqueRawEvents += opaque.length
  const truncated = opaque.filter((event) => event.data['truncated'] === true)
  truncatedEvents += truncated.length
  const sourceLines = truncated.length > 0 ? readAllFrames(session.file) : []
  const matchedSourceIndexes = new Set<number>()

  for (const event of opaque) {
    if (event.data['truncated'] !== true) {
      const type = sourceType(event.data['line'])
      counts.set(type, (counts.get(type) ?? 0) + 1)
      continue
    }

    const prefix = event.data['line']
    const originalLength = event.data['originalLength']
    const sourceIndex = sourceLines.findIndex((line, index) =>
      !matchedSourceIndexes.has(index) && typeof prefix === 'string' && line.length === originalLength && line.startsWith(prefix),
    )
    if (sourceIndex < 0) {
      unmatchedTruncatedFrames++
      counts.set('<unmatched-truncated>', (counts.get('<unmatched-truncated>') ?? 0) + 1)
      continue
    }
    matchedSourceIndexes.add(sourceIndex)
    matchedTruncatedFrames++
    const type = sourceType(sourceLines[sourceIndex])
    counts.set(type, (counts.get(type) ?? 0) + 1)
  }
}

assert.equal(opaqueRawEvents, [...counts.values()].reduce((sum, count) => sum + count, 0))
assert.equal(matchedTruncatedFrames + unmatchedTruncatedFrames, truncatedEvents)
process.stdout.write(JSON.stringify({
  sessions: { total: sessions.length, full, tail },
  candidate: {
    rawEvents,
    opaqueRawEvents,
    truncatedEvents,
    projectedCompactionSummaryCalls,
    projectedCompactionSummaryCallsByCoverage: {
      full: projectedCompactionSummaryCallsFull,
      tail: projectedCompactionSummaryCallsTail,
    },
  },
  truncatedSourceMatch: { matched: matchedTruncatedFrames, unmatched: unmatchedTruncatedFrames },
  opaqueByType: Object.fromEntries([...counts].sort(([a], [b]) => a.localeCompare(b))),
}, null, 2) + '\n')
