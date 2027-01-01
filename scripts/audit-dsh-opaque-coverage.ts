/** Read-only, anonymous audit of DSH raw coverage and truncated-frame matches. */
import assert from 'node:assert/strict'
import { readAllFrames } from '../src/live.ts'
import { isOpaqueRawEvent } from '../src/schema.ts'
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

function valueKind(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (typeof value === 'object') return 'object'
  return typeof value
}

function schemaShape(line: unknown): string {
  if (typeof line !== 'string') return JSON.stringify({ parsed: false })
  try {
    const event = object(JSON.parse(line) as unknown)
    const data = object(event['data'])
    const message = object(data['message'])
    const source = object(message['source'])
    const blocks = Array.isArray(message['content']) ? message['content'].map(object) : []
    return JSON.stringify({
      envelopeKeys: Object.keys(event).sort(),
      dataKeys: Object.keys(data).sort(),
      dataFieldKinds: Object.fromEntries(Object.keys(data).sort().map((key) => [key, valueKind(data[key])])),
      messageKeys: Object.keys(message).sort(),
      sourceKeys: Object.keys(source).sort(),
      contentBlocks: blocks.length,
      contentBlockShapes: [...new Set(blocks.map((block) => Object.keys(block).sort().join(',')))].sort(),
    })
  } catch {
    return JSON.stringify({ parsed: false })
  }
}

const fullRead = process.argv.includes('--full')
const sessions = discoverAll(defaultRoots()).filter((session) => session.runtime === 'dsh')
const counts = new Map<string, number>()
const schemaShapes = new Map<string, Map<string, number>>()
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
let projectedDeveloperMessageEvents = 0
let projectedModelSelectionEvents = 0
const projectedSchemaMarkers = new Map<string, number>()

for (const session of sessions) {
  const decoded = decodeSessionWithDiagnostics(session, fullRead, 1)
  const isTail = !fullRead && decoded.events.length > 0 && session.size > FULL_LOAD_LIMIT
  if (isTail) tail++
  else full++
  rawEvents += decoded.diagnostics.rawEvents
  const projectedForSession = decoded.events.filter((event) =>
    event.kind === 'llm.activity' && object(event.data['source'])['type'] === 'compaction/summary',
  ).length
  projectedCompactionSummaryCalls += projectedForSession
  if (isTail) projectedCompactionSummaryCallsTail += projectedForSession
  else projectedCompactionSummaryCallsFull += projectedForSession
  projectedDeveloperMessageEvents += decoded.events.filter((event) =>
    event.kind === 'raw' && event.data['stream'] === 'dsh-schema-projected' && event.data['line'] === 'developer/message',
  ).length
  projectedModelSelectionEvents += decoded.events.filter((event) =>
    event.kind === 'raw' && event.data['stream'] === 'dsh-schema-projected' && event.data['line'] === 'model/selection',
  ).length
  for (const event of decoded.events) {
    if (event.kind !== 'raw' || event.data['stream'] !== 'dsh-schema-projected' || typeof event.data['line'] !== 'string') continue
    projectedSchemaMarkers.set(event.data['line'], (projectedSchemaMarkers.get(event.data['line']) ?? 0) + 1)
  }

  const opaque = decoded.events.filter((event) => isOpaqueRawEvent(event, 'dsh'))
  opaqueRawEvents += opaque.length
  const truncated = opaque.filter((event) => event.data['truncated'] === true)
  truncatedEvents += truncated.length
  const sourceLines = truncated.length > 0 ? readAllFrames(session.file) : []
  const matchedSourceIndexes = new Set<number>()

  for (const event of opaque) {
    let line: unknown = event.data['line']
    if (event.data['truncated'] !== true) {
      const type = sourceType(line)
      counts.set(type, (counts.get(type) ?? 0) + 1)
      const shape = schemaShape(line)
      const byShape = schemaShapes.get(type) ?? new Map<string, number>()
      byShape.set(shape, (byShape.get(shape) ?? 0) + 1)
      schemaShapes.set(type, byShape)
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
    line = sourceLines[sourceIndex]
    const type = sourceType(line)
    counts.set(type, (counts.get(type) ?? 0) + 1)
    const shape = schemaShape(line)
    const byShape = schemaShapes.get(type) ?? new Map<string, number>()
    byShape.set(shape, (byShape.get(shape) ?? 0) + 1)
    schemaShapes.set(type, byShape)
  }
}

assert.equal(opaqueRawEvents, [...counts.values()].reduce((sum, count) => sum + count, 0))
assert.equal(matchedTruncatedFrames + unmatchedTruncatedFrames, truncatedEvents)
process.stdout.write(JSON.stringify({
  readMode: fullRead ? 'full' : 'default-tail-policy',
  sessions: { total: sessions.length, full, tail },
  candidate: {
    rawEvents,
    opaqueRawEvents,
    truncatedEvents,
    projectedCompactionSummaryCalls,
    projectedDeveloperMessageEvents,
    projectedModelSelectionEvents,
    projectedSchemaMarkersByType: Object.fromEntries([...projectedSchemaMarkers].sort(([a], [b]) => a.localeCompare(b))),
    projectedCompactionSummaryCallsByCoverage: {
      full: projectedCompactionSummaryCallsFull,
      tail: projectedCompactionSummaryCallsTail,
    },
  },
  truncatedSourceMatch: { matched: matchedTruncatedFrames, unmatched: unmatchedTruncatedFrames },
  opaqueByType: Object.fromEntries([...counts].sort(([a], [b]) => a.localeCompare(b))),
  opaqueSchemaByType: Object.fromEntries([...counts].sort(([a], [b]) => a.localeCompare(b)).map(([type, count]) => [
    type,
    {
      count,
      shapes: [...(schemaShapes.get(type) ?? new Map())]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([shape, occurrences]) => ({ count: occurrences, shape: JSON.parse(shape) })),
    },
  ])),
}, null, 2) + '\n')
