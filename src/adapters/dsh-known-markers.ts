/** Strict, payload-free markers for DSH team events whose historical projection is ignored. */

type Json = Record<string, unknown>

export type DshKnownMarkerType =
  | 'team/member'
  | 'team/message/queued'
  | 'team/message/delivered'
  | 'compaction/start'
  | 'compaction/end'
  | 'session/end-seed'
  | 'session-log-deepseek/delivery-accepted'

export type DshKnownMarker = {
  readonly seq: number
  readonly type: DshKnownMarkerType
}

export type DshKnownMarkerProjection = {
  readonly markers: readonly DshKnownMarker[]
  /** A malformed or unsupported type keeps every row of that type opaque. */
  readonly rejectedTypes: readonly DshKnownMarkerType[]
}

type Event = Json & { type: string; seq: number }

const KNOWN_MARKER_TYPES = new Set<DshKnownMarkerType>([
  'team/member',
  'team/message/queued',
  'team/message/delivered',
  'compaction/start',
  'compaction/end',
  'session/end-seed',
  'session-log-deepseek/delivery-accepted',
])
const ENVELOPE_KEYS = new Set(['type', 'seq', 'time', 'data', 'ignorable'])
const MEMBER_DATA_KEYS = new Set(['member', 'teamId', 'version'])
const MEMBER_KEYS = new Set(['context', 'description', 'error', 'id', 'name', 'phase', 'provider'])
const QUEUED_DATA_KEYS = new Set(['message', 'teamId', 'version'])
const MESSAGE_KEYS = new Set(['content', 'id', 'senderId', 'senderName', 'targetId'])
const TEXT_BLOCK_KEYS = new Set(['text', 'type'])
const DELIVERED_DATA_KEYS = new Set(['messageId', 'targetId', 'teamId', 'version'])
const COMPACTION_START_DATA_KEYS = new Set(['compactionId', 'sourceCommandId', 'turn'])
const COMPACTION_END_DATA_KEYS = new Set(['compactionId', 'error', 'sourceCommandId', 'turn'])
const SESSION_END_SEED_DATA_KEYS = new Set(['inherited'])
const DELIVERY_ACCEPTED_DATA_KEYS = new Set(['sessionFormatVersion', 'sessionId', 'throughSeq'])
const MEMBER_CONTEXTS = new Set(['fork', 'fresh'])
const MEMBER_PHASES = new Set(['provisioning', 'failed', 'active'])

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isSeq = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0)
const hasOnlyKeys = (value: Json, allowed: ReadonlySet<string>): boolean =>
  Object.keys(value).every((key) => allowed.has(key))
const hasKeys = (value: Json, required: readonly string[]): boolean =>
  required.every((key) => Object.hasOwn(value, key))
const isString = (value: unknown): value is string => typeof value === 'string'
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const isOptionalSeq = (value: unknown): boolean => value === null || isSeq(value)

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
    if (value['seq'] === undefined && value['type'] === 'session') continue
    if (!isSeq(value['seq']) || value['seq'] <= previousSeq) return undefined
    previousSeq = value['seq']
    events.push(value as Event)
  }
  return events
}

function validEnvelope(event: Event): boolean {
  return hasOnlyKeys(event, ENVELOPE_KEYS)
    && isSeq(event['seq'])
    && typeof event['time'] === 'number'
    && Number.isSafeInteger(event['time'])
    && event['time'] >= 0
    && !Object.is(event['time'], -0)
    && (event['ignorable'] === undefined || event['ignorable'] === true)
    && isObject(event['data'])
}

function validMember(dataValue: unknown): boolean {
  if (!isObject(dataValue) || !hasOnlyKeys(dataValue, MEMBER_DATA_KEYS)
    || !hasKeys(dataValue, ['member', 'teamId', 'version'])
    || dataValue['version'] !== 2 || !isString(dataValue['teamId'])) return false
  const member = dataValue['member']
  if (!isObject(member) || !hasOnlyKeys(member, MEMBER_KEYS)
    || !hasKeys(member, ['context', 'description', 'id', 'name', 'phase', 'provider'])) return false
  return MEMBER_CONTEXTS.has(String(member['context']))
    && isString(member['description'])
    && (member['error'] === undefined || isString(member['error']))
    && isString(member['id'])
    && isString(member['name'])
    && MEMBER_PHASES.has(String(member['phase']))
    && isString(member['provider'])
}

function validQueuedMessage(dataValue: unknown): boolean {
  if (!isObject(dataValue) || !hasOnlyKeys(dataValue, QUEUED_DATA_KEYS)
    || !hasKeys(dataValue, ['message', 'teamId', 'version'])
    || dataValue['version'] !== 2 || !isString(dataValue['teamId'])) return false
  const message = dataValue['message']
  if (!isObject(message) || !hasOnlyKeys(message, MESSAGE_KEYS)
    || !hasKeys(message, ['content', 'id', 'senderId', 'senderName', 'targetId'])
    || !isString(message['id']) || !isString(message['senderId'])
    || !isString(message['senderName']) || !isString(message['targetId'])
    || !Array.isArray(message['content'])) return false

  // All queued records in the accepted real cohort use DSH's text block.
  // Other official message-content variants remain opaque until observed and audited.
  return message['content'].every((block) => isObject(block)
    && hasOnlyKeys(block, TEXT_BLOCK_KEYS)
    && hasKeys(block, ['text', 'type'])
    && block['type'] === 'text'
    && isString(block['text']))
}

function validDeliveredMessage(dataValue: unknown): boolean {
  return isObject(dataValue)
    && hasOnlyKeys(dataValue, DELIVERED_DATA_KEYS)
    && hasKeys(dataValue, ['messageId', 'targetId', 'teamId', 'version'])
    && dataValue['version'] === 2
    && isString(dataValue['messageId'])
    && isString(dataValue['targetId'])
    && isString(dataValue['teamId'])
}

function validCompactionStart(dataValue: unknown): boolean {
  return isObject(dataValue)
    && hasOnlyKeys(dataValue, COMPACTION_START_DATA_KEYS)
    && hasKeys(dataValue, ['compactionId', 'turn'])
    && isString(dataValue['compactionId'])
    && isOptionalSeq(dataValue['turn'])
    && (dataValue['sourceCommandId'] === undefined || isString(dataValue['sourceCommandId']))
}

function validCompactionEnd(dataValue: unknown): boolean {
  return isObject(dataValue)
    && hasOnlyKeys(dataValue, COMPACTION_END_DATA_KEYS)
    && hasKeys(dataValue, ['compactionId', 'turn'])
    && isString(dataValue['compactionId'])
    && isOptionalSeq(dataValue['turn'])
    && (dataValue['error'] === undefined || isString(dataValue['error']))
    && (dataValue['sourceCommandId'] === undefined || isString(dataValue['sourceCommandId']))
}

function validSessionEndSeed(dataValue: unknown): boolean {
  return isObject(dataValue)
    && hasOnlyKeys(dataValue, SESSION_END_SEED_DATA_KEYS)
    && (dataValue['inherited'] === undefined || dataValue['inherited'] === true)
}

function validDeliveryAccepted(dataValue: unknown): boolean {
  return isObject(dataValue)
    && hasOnlyKeys(dataValue, DELIVERY_ACCEPTED_DATA_KEYS)
    && hasKeys(dataValue, ['sessionId', 'throughSeq'])
    && isString(dataValue['sessionId'])
    && isSeq(dataValue['throughSeq'])
    && (dataValue['sessionFormatVersion'] === undefined || isFiniteNumber(dataValue['sessionFormatVersion']))
}

function isValidEvent(event: Event): event is Event & { type: DshKnownMarkerType } {
  if (!KNOWN_MARKER_TYPES.has(event['type'] as DshKnownMarkerType) || !validEnvelope(event)) return false
  if (event['type'] === 'team/member') return validMember(event['data'])
  if (event['type'] === 'team/message/queued') return validQueuedMessage(event['data'])
  if (event['type'] === 'team/message/delivered') return validDeliveredMessage(event['data'])
  if (event['type'] === 'compaction/start') return validCompactionStart(event['data'])
  if (event['type'] === 'compaction/end') return validCompactionEnd(event['data'])
  if (event['type'] === 'session/end-seed') return validSessionEndSeed(event['data'])
  return validDeliveryAccepted(event['data'])
}

/**
 * Recognize catalogued DSH marker shapes without restoring their historical
 * payload projection. Only source type and seq survive; private payload values
 * never leave this validator.
 */
export function projectDshKnownMarkers(lines: readonly string[]): DshKnownMarkerProjection {
  const events = parseEvents(lines)
  if (!events) return { markers: [], rejectedTypes: [...KNOWN_MARKER_TYPES] }

  const relevant = events.filter((event) => KNOWN_MARKER_TYPES.has(event['type'] as DshKnownMarkerType))
  const grouped = new Map<DshKnownMarkerType, Event[]>()
  for (const event of relevant) {
    const type = event['type'] as DshKnownMarkerType
    const group = grouped.get(type) ?? []
    group.push(event)
    grouped.set(type, group)
  }

  const markers: DshKnownMarker[] = []
  const rejectedTypes: DshKnownMarkerType[] = []
  for (const [type, group] of grouped) {
    if (!group.every(isValidEvent)) {
      rejectedTypes.push(type)
      continue
    }
    markers.push(...group.map((event) => ({ seq: event.seq, type })))
  }
  markers.sort((a, b) => a.seq - b.seq)
  return { markers, rejectedTypes }
}
