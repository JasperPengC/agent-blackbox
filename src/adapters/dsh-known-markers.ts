/** Strict, payload-free markers for DSH team events whose historical projection is ignored. */

type Json = Record<string, unknown>

export type DshTeamEventType = 'team/member' | 'team/message/queued' | 'team/message/delivered'

export type DshTeamMarker = {
  readonly seq: number
  readonly type: DshTeamEventType
}

export type DshTeamProjection = {
  readonly markers: readonly DshTeamMarker[]
  /** A malformed or unsupported type keeps every row of that type opaque. */
  readonly rejectedTypes: readonly DshTeamEventType[]
}

type Event = Json & { type: string; seq: number }

const TEAM_TYPES = new Set<DshTeamEventType>([
  'team/member',
  'team/message/queued',
  'team/message/delivered',
])
const ENVELOPE_KEYS = new Set(['type', 'seq', 'time', 'data', 'ignorable'])
const MEMBER_DATA_KEYS = new Set(['member', 'teamId', 'version'])
const MEMBER_KEYS = new Set(['context', 'description', 'error', 'id', 'name', 'phase', 'provider'])
const QUEUED_DATA_KEYS = new Set(['message', 'teamId', 'version'])
const MESSAGE_KEYS = new Set(['content', 'id', 'senderId', 'senderName', 'targetId'])
const TEXT_BLOCK_KEYS = new Set(['text', 'type'])
const DELIVERED_DATA_KEYS = new Set(['messageId', 'targetId', 'teamId', 'version'])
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

function isValidEvent(event: Event): event is Event & { type: DshTeamEventType } {
  if (!TEAM_TYPES.has(event['type'] as DshTeamEventType) || !validEnvelope(event)) return false
  if (event['type'] === 'team/member') return validMember(event['data'])
  if (event['type'] === 'team/message/queued') return validQueuedMessage(event['data'])
  return validDeliveredMessage(event['data'])
}

/**
 * Recognize the v2 team roster/mailbox log shapes without restoring their
 * historical projection. Only source type and seq survive; message text,
 * teammate identities, and team IDs never leave this validator.
 */
export function projectDshTeamMarkers(lines: readonly string[]): DshTeamProjection {
  const events = parseEvents(lines)
  if (!events) return { markers: [], rejectedTypes: [...TEAM_TYPES] }

  const relevant = events.filter((event) => TEAM_TYPES.has(event['type'] as DshTeamEventType))
  const grouped = new Map<DshTeamEventType, Event[]>()
  for (const event of relevant) {
    const type = event['type'] as DshTeamEventType
    const group = grouped.get(type) ?? []
    group.push(event)
    grouped.set(type, group)
  }

  const markers: DshTeamMarker[] = []
  const rejectedTypes: DshTeamEventType[] = []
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
