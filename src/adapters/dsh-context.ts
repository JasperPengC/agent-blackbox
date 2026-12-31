/** Context-checked, redacted projections for DSH approval and image-offload events. */

type Json = Record<string, unknown>

export type DshApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

export type DshContextMarker =
  | { readonly seq: number; readonly kind: 'approval'; readonly phase: 'asked' }
  | { readonly seq: number; readonly kind: 'approval'; readonly phase: 'decided'; readonly outcome: DshApprovalOutcome }
  | {
      readonly seq: number
      readonly kind: 'image-offload'
      readonly targets: readonly { readonly seq: number; readonly imageIndexes: readonly number[] }[]
    }

export type DshContextProjection = {
  readonly markers: readonly DshContextMarker[]
  /** A rejected family is left wholly opaque; no raw source payload is returned here. */
  readonly rejectedFamilies: readonly ('approval' | 'image-offload')[]
}

type Event = Json & { type: string; seq: number }
type ImageTarget = { seq: number; imageIndexes: number[] }
type ImageOccurrences = { count: number; preOffloaded: ReadonlySet<number> }

const APPROVAL_OUTCOMES = new Set<DshApprovalOutcome>(['allowed-once', 'rejected', 'cancelled', 'unavailable'])
const SURFACE_TYPES = new Set(['system/message', 'user/message', 'developer/message', 'assistant/message', 'tool/result'])
const ENVELOPE_KEYS = new Set(['type', 'seq', 'time', 'data', 'ignorable'])
const SURFACE_ENVELOPE_KEYS = new Set([...ENVELOPE_KEYS, 'surfaceOp', 'sourceEventSeqs'])
const CONTENT_BLOCK_TYPES = new Set(['text', 'reasoning', 'tool-call', 'tool-addition', 'tool-removal', 'file', 'image'])

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isIndex = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0)
const hasOnlyKeys = (value: Json, allowed: ReadonlySet<string>): boolean =>
  Object.keys(value).every((key) => allowed.has(key))
const hasKeys = (value: Json, required: readonly string[]): boolean =>
  required.every((key) => Object.hasOwn(value, key))

function parseEvents(lines: readonly string[]): Event[] | undefined {
  const events: Event[] = []
  let previousSeq = -1
  for (const line of lines) {
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      return undefined
    }
    if (!isObject(value) || typeof value['type'] !== 'string') return undefined
    const seq = value['seq']
    if (seq === undefined) {
      if (value['type'] === 'session') continue
      return undefined
    }
    if (!isIndex(seq) || seq <= previousSeq) return undefined
    previousSeq = seq
    events.push(value as Event)
  }
  return events
}

function validEnvelope(event: Event, allowed = ENVELOPE_KEYS): boolean {
  return hasOnlyKeys(event, allowed)
    && isIndex(event['seq'])
    && typeof event['time'] === 'number'
    && Number.isSafeInteger(event['time'])
    && event['time'] >= 0
    && (event['ignorable'] === undefined || event['ignorable'] === true)
    && isObject(event['data'])
}

function projectApprovals(events: readonly Event[]): DshContextMarker[] | undefined {
  const asked = new Map<string, { event: Event; data: Json }>()
  const decided = new Map<string, { event: Event; data: Json }>()
  const relevant = events.filter((event) => event['type'] === 'approval/asked' || event['type'] === 'approval/decided')
  for (const event of relevant) {
    if (!validEnvelope(event) || !isObject(event['data'])) return undefined
    const data = event['data']
    if (event['type'] === 'approval/asked') {
      if (!hasOnlyKeys(data, new Set(['id', 'toolName', 'callId', 'reason']))
        || typeof data['id'] !== 'string' || data['id'].length === 0
        || typeof data['toolName'] !== 'string' || data['toolName'].length === 0
        || (data['callId'] !== undefined && (typeof data['callId'] !== 'string' || data['callId'].length === 0))
        || (data['reason'] !== undefined && typeof data['reason'] !== 'string')
        || asked.has(data['id'])) return undefined
      asked.set(data['id'], { event, data })
    } else {
      if (!hasOnlyKeys(data, new Set(['id', 'outcome']))
        || typeof data['id'] !== 'string' || data['id'].length === 0
        || typeof data['outcome'] !== 'string' || !APPROVAL_OUTCOMES.has(data['outcome'] as DshApprovalOutcome)
        || decided.has(data['id'])) return undefined
      decided.set(data['id'], { event, data })
    }
  }
  if (asked.size !== decided.size) return undefined

  const markers: DshContextMarker[] = []
  for (const [id, ask] of asked) {
    const decision = decided.get(id)
    if (!decision || ask.event.seq >= decision.event.seq) return undefined
    const callId = ask.data['callId']
    if (typeof callId === 'string') {
      const matchingCalls = events.filter((event) => {
        if (event['type'] !== 'tool/call' || event.seq >= ask.event.seq || !isObject(event['data'])) return false
        return event['data']['callId'] === callId && event['data']['name'] === ask.data['toolName']
      })
      if (matchingCalls.length !== 1) return undefined
    }
    markers.push({ seq: ask.event.seq, kind: 'approval', phase: 'asked' })
    markers.push({
      seq: decision.event.seq,
      kind: 'approval',
      phase: 'decided',
      outcome: decision.data['outcome'] as DshApprovalOutcome,
    })
  }
  return markers
}

function messageContent(event: Event): unknown {
  const data = event['data']
  if (!isObject(data)) return undefined
  if (event['type'] === 'user/message') return data['content']
  if (event['type'] === 'tool/result') {
    const message = data['message']
    return isObject(message) ? message['content'] : undefined
  }
  return undefined
}

function imageOccurrences(content: unknown): ImageOccurrences | undefined {
  if (!Array.isArray(content)) return undefined
  let count = 0
  const preOffloaded = new Set<number>()
  for (const block of content) {
    if (!isObject(block) || typeof block['type'] !== 'string' || !CONTENT_BLOCK_TYPES.has(block['type'])) return undefined
    if (block['type'] === 'image') {
      if (block['offloaded'] !== undefined && block['offloaded'] !== true) return undefined
      if (block['offloaded'] === true) preOffloaded.add(count)
      count += 1
    }
  }
  return { count, preOffloaded }
}

function surfaceOp(event: Event): { kind: 'append' } | { kind: 'replace'; start: number; end: number } | undefined {
  const op = event['surfaceOp']
  if (op === 'append') return { kind: 'append' }
  if (!isObject(op) || !hasOnlyKeys(op, new Set(['op', 'startSeq', 'endSeq']))
    || op['op'] !== 'replace' || !isIndex(op['startSeq']) || !isIndex(op['endSeq'])) return undefined
  return { kind: 'replace', start: op['startSeq'], end: op['endSeq'] }
}

function projectImageOffloads(events: readonly Event[]): DshContextMarker[] | undefined {
  const offloads = events.filter((event) => event['type'] === 'image/offload')
  if (offloads.length === 0) return []
  const surface: number[] = []
  const bySeq = new Map(events.map((event) => [event.seq, event]))
  const occurrences = new Map<number, ImageOccurrences>()
  const offloaded = new Map<number, Set<number>>()
  const markers: DshContextMarker[] = []

  for (const event of events) {
    if (SURFACE_TYPES.has(event['type'])) {
      if (!validEnvelope(event, SURFACE_ENVELOPE_KEYS)) return undefined
      if (event['type'] === 'assistant/message' && Object.hasOwn(event, 'sourceEventSeqs')) return undefined
      const sourceEventSeqs = event['sourceEventSeqs']
      if (sourceEventSeqs !== undefined) {
        if (!Array.isArray(sourceEventSeqs) || sourceEventSeqs.length === 0
          || !sourceEventSeqs.every(isIndex)
          || sourceEventSeqs.some((sourceSeq) => sourceSeq >= event.seq || !bySeq.has(sourceSeq))
          || new Set(sourceEventSeqs).size !== sourceEventSeqs.length) return undefined
      }
      const op = surfaceOp(event)
      if (!op) return undefined
      const content = messageContent(event)
      if (event['type'] === 'user/message' || event['type'] === 'tool/result') {
        const images = imageOccurrences(content)
        if (images === undefined) return undefined
        occurrences.set(event.seq, images)
      }
      if (op.kind === 'append') {
        surface.push(event.seq)
      } else {
        const first = surface.indexOf(op.start)
        const last = surface.indexOf(op.end)
        if (first < 0 || last < first || !Array.isArray(event['sourceEventSeqs'])) return undefined
        const sources = event['sourceEventSeqs']
        if (!sources.every(isIndex) || sources.some((seq) => seq >= event.seq)
          || new Set(sources).size !== sources.length) return undefined
        const removed = surface.slice(first, last + 1)
        if (removed.some((seq) => !sources.includes(seq))) return undefined
        surface.splice(first, removed.length, event.seq)
      }
    }

    if (event['type'] !== 'image/offload') continue
    if (!validEnvelope(event) || !hasOnlyKeys(event['data'] as Json, new Set(['targets']))) return undefined
    const data = event['data'] as Json
    if (!Array.isArray(data['targets']) || data['targets'].length === 0) return undefined
    const targetSeqs = new Set<number>()
    const targets: ImageTarget[] = []
    for (const rawTarget of data['targets']) {
      if (!isObject(rawTarget) || !hasOnlyKeys(rawTarget, new Set(['seq', 'imageIndexes']))
        || !isIndex(rawTarget['seq']) || !Array.isArray(rawTarget['imageIndexes'])
        || rawTarget['imageIndexes'].length === 0) return undefined
      const targetSeq = rawTarget['seq']
      const targetEvent = bySeq.get(targetSeq)
      const images = occurrences.get(targetSeq)
      if (targetSeq >= event.seq || targetSeqs.has(targetSeq) || !surface.includes(targetSeq)
        || (targetEvent?.type !== 'user/message' && targetEvent?.type !== 'tool/result')
        || images === undefined) return undefined
      targetSeqs.add(targetSeq)
      let previous = -1
      const indexes: number[] = []
      const alreadyOffloaded = offloaded.get(targetSeq) ?? new Set<number>(images.preOffloaded)
      for (const rawIndex of rawTarget['imageIndexes']) {
        if (!isIndex(rawIndex) || rawIndex <= previous || rawIndex >= images.count || alreadyOffloaded.has(rawIndex)) return undefined
        previous = rawIndex
        indexes.push(rawIndex)
      }
      targets.push({ seq: targetSeq, imageIndexes: indexes })
    }
    for (const target of targets) {
      const selected = offloaded.get(target.seq)
        ?? new Set<number>(occurrences.get(target.seq)?.preOffloaded ?? [])
      for (const index of target.imageIndexes) selected.add(index)
      offloaded.set(target.seq, selected)
    }
    markers.push({ seq: event.seq, kind: 'image-offload', targets })
  }
  return markers
}

/**
 * Project only context-proven DSH markers. Any malformed relation rejects its
 * whole event family, and incomplete sources never produce a marker.
 */
export function projectDshContextMarkers(lines: readonly string[], complete: boolean): DshContextProjection {
  const events = parseEvents(lines)
  if (!events) {
    return { markers: [], rejectedFamilies: ['approval', 'image-offload'] }
  }
  const hasApproval = events.some((event) => event['type'] === 'approval/asked' || event['type'] === 'approval/decided')
  const hasImageOffload = events.some((event) => event['type'] === 'image/offload')
  if (!complete) {
    return {
      markers: [],
      rejectedFamilies: [...(hasApproval ? ['approval' as const] : []), ...(hasImageOffload ? ['image-offload' as const] : [])],
    }
  }

  const markers: DshContextMarker[] = []
  const rejectedFamilies: Array<'approval' | 'image-offload'> = []
  if (hasApproval) {
    const approvalMarkers = projectApprovals(events)
    if (approvalMarkers) markers.push(...approvalMarkers)
    else rejectedFamilies.push('approval')
  }
  if (hasImageOffload) {
    const imageMarkers = projectImageOffloads(events)
    if (imageMarkers) markers.push(...imageMarkers)
    else rejectedFamilies.push('image-offload')
  }
  markers.sort((a, b) => a.seq - b.seq)
  return { markers, rejectedFamilies }
}
