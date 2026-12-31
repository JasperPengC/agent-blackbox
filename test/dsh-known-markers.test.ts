import { test } from 'node:test'
import assert from 'node:assert/strict'

import { projectDshKnownMarkers } from '../src/adapters/dsh-known-markers.ts'

const row = (type: string, seq: number, data: Record<string, unknown>, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ type, seq, time: seq + 100, data, ...extra })

const member = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  version: 2,
  teamId: 'private-team-id',
  member: {
    context: 'fork',
    description: 'private teammate description',
    id: 'private-member-id',
    name: 'private teammate name',
    phase: 'active',
    provider: 'private-provider',
  },
  ...overrides,
})

const queued = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  version: 2,
  teamId: 'private-team-id',
  message: {
    id: 'private-message-id',
    senderId: 'private-sender-id',
    senderName: 'private sender name',
    targetId: 'private-target-id',
    content: [{ type: 'text', text: 'private queued message body' }],
  },
  ...overrides,
})

const delivered = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  version: 2,
  teamId: 'private-team-id',
  messageId: 'private-message-id',
  targetId: 'private-target-id',
  ...overrides,
})

const compactionStart = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  compactionId: 'private-compaction-id',
  turn: 3,
  sourceCommandId: 'private-command-id',
  ...overrides,
})

const compactionEnd = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  compactionId: 'private-compaction-id',
  turn: 3,
  error: 'private compaction error',
  ...overrides,
})

const deliveryAccepted = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  sessionId: 'private-session-id',
  throughSeq: 42,
  sessionFormatVersion: 4,
  ...overrides,
})

const prune = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  shadowedRange: { start: 2, end: 1 },
  shadowedSeqs: [2, 1],
  shadowedTokenCount: 321,
  ...overrides,
})

const surfaceAppend = (type: string, seq: number): string => row(type, seq, {}, { surfaceOp: 'append' })

const surfaceReplace = (type: string, seq: number, startSeq: number, endSeq: number, sourceEventSeqs: number[]): string =>
  row(type, seq, {}, { surfaceOp: { op: 'replace', startSeq, endSeq }, sourceEventSeqs })

const goalSnapshotChange = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  kind: 'goal/change',
  version: 1,
  operation: 'block',
  goal: {
    id: 'private-goal-id',
    revision: 2,
    objective: 'private objective text',
    phase: 'blocked',
    maxGoalRounds: 8,
    blockedReason: { code: 'private-code', message: 'private blocked reason' },
  },
  roundsStarted: 1,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_001,
  ...overrides,
})

const goalClearChange = (): Record<string, unknown> => ({
  kind: 'goal/change',
  version: 1,
  operation: 'clear',
  cleared: { id: 'private-cleared-goal-id', revision: 3 },
  clearedAt: 1_700_000_000_002,
})

const continuableDescriptor = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  mode: 'continuable',
  version: 1,
  label: 'private subagent label',
  provider: 'private provider',
  agentModel: 'private model',
  agentProvider: 'private agent provider',
  agentReasoningEffort: 'private reasoning effort',
  persona: 'private persona',
  toolFilter: { allow: ['private allowed tool'], deny: ['private denied tool'] },
  ...overrides,
})

const oneShotDescriptor = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  mode: 'one-shot',
  version: 1,
  provider: 'private one-shot provider',
  label: 'private one-shot label',
  ...overrides,
})

const teamTask = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  version: 2,
  teamId: 'private task team id',
  task: {
    id: 'private task id',
    revision: 4,
    subject: 'private task subject',
    description: 'private task description',
    status: 'in_progress',
    ownerId: 'private owner id',
    ownerName: 'private owner name',
    blockedBy: ['private blocker id'],
    writeScopes: ['private write scope'],
  },
  ...overrides,
})

test('DSH team markers recognize exact v2 roster/mailbox shapes and discard payload values', () => {
  const projection = projectDshKnownMarkers([
    row('team/member', 0, member()),
    row('team/message/queued', 1, queued()),
    row('team/message/delivered', 2, delivered()),
  ])
  assert.deepEqual(projection, {
    markers: [
      { seq: 0, type: 'team/member' },
      { seq: 1, type: 'team/message/queued' },
      { seq: 2, type: 'team/message/delivered' },
    ],
    rejectedTypes: [],
  })
  const output = JSON.stringify(projection)
  for (const privateValue of [
    'private-team-id', 'private-member-id', 'private teammate description', 'private queued message body',
    'private-message-id', 'private-target-id', 'private-provider',
  ]) assert.equal(output.includes(privateValue), false)
})

test('a lone queued or delivered event is a valid historical marker without inferred pairing', () => {
  assert.deepEqual(projectDshKnownMarkers([row('team/message/queued', 4, queued())]), {
    markers: [{ seq: 4, type: 'team/message/queued' }],
    rejectedTypes: [],
  })
  assert.deepEqual(projectDshKnownMarkers([row('team/message/delivered', 7, delivered())]), {
    markers: [{ seq: 7, type: 'team/message/delivered' }],
    rejectedTypes: [],
  })
})

test('malformed team/member rows reject every member marker but not independent message types', () => {
  const malformed = member({ extra: 'unknown' })
  const invalidNested = member({ member: { ...member()['member'] as object, phase: 'running' } })
  const projection = projectDshKnownMarkers([
    row('team/member', 0, member()),
    row('team/member', 1, malformed),
    row('team/member', 2, invalidNested),
    row('team/message/queued', 3, queued()),
  ])
  assert.deepEqual(projection, {
    markers: [{ seq: 3, type: 'team/message/queued' }],
    rejectedTypes: ['team/member'],
  })
})

test('wrong team version and malformed queued message content stay opaque as whole types', () => {
  const withWrongVersion = queued({ version: 3 })
  const withExtraTextField = queued({
    message: {
      ...(queued()['message'] as Record<string, unknown>),
      content: [{ type: 'text', text: 'private body', unexpected: true }],
    },
  })
  const unsupportedContentVariant = queued({
    message: {
      ...(queued()['message'] as Record<string, unknown>),
      content: [{ type: 'tool-call', id: 'call', name: 'tool', arguments: '{}' }],
    },
  })
  const projection = projectDshKnownMarkers([
    row('team/message/queued', 0, queued()),
    row('team/message/queued', 1, withWrongVersion),
    row('team/message/queued', 2, withExtraTextField),
    row('team/message/queued', 3, unsupportedContentVariant),
    row('team/message/delivered', 4, delivered()),
  ])
  assert.deepEqual(projection, {
    markers: [{ seq: 4, type: 'team/message/delivered' }],
    rejectedTypes: ['team/message/queued'],
  })
})

test('malformed delivered records and unknown envelope fields reject every delivered marker', () => {
  const projection = projectDshKnownMarkers([
    row('team/message/delivered', 0, delivered()),
    row('team/message/delivered', 1, delivered({ extra: true })),
    row('team/message/delivered', 2, delivered(), { surfaceOp: 'append' }),
  ])
  assert.deepEqual(projection, {
    markers: [],
    rejectedTypes: ['team/message/delivered'],
  })
  const badEnvelope = projectDshKnownMarkers([
    row('team/message/delivered', 0, delivered(), { surfaceOp: 'append' }),
  ])
  assert.deepEqual(badEnvelope, { markers: [], rejectedTypes: ['team/message/delivered'] })
})

test('invalid source ordering or malformed JSON disables all team projections', () => {
  assert.deepEqual(projectDshKnownMarkers([
    row('team/member', 2, member()),
    row('team/message/queued', 1, queued()),
  ]), {
    markers: [],
    rejectedTypes: [
      'team/member',
      'team/message/queued',
      'team/message/delivered',
      'compaction/start',
      'compaction/end',
      'session/end-seed',
      'session-log-deepseek/delivery-accepted',
      'compaction/prune',
      'goal/change',
      'subagent/descriptor',
      'team/task',
    ],
  })
  assert.deepEqual(projectDshKnownMarkers([
    row('team/member', 0, member()),
    '{not-json',
  ]), {
    markers: [],
    rejectedTypes: [
      'team/member',
      'team/message/queued',
      'team/message/delivered',
      'compaction/start',
      'compaction/end',
      'session/end-seed',
      'session-log-deepseek/delivery-accepted',
      'compaction/prune',
      'goal/change',
      'subagent/descriptor',
      'team/task',
    ],
  })
})

test('catalogued DSH lifecycle rows become payload-free markers with optional fields validated', () => {
  const projection = projectDshKnownMarkers([
    row('compaction/start', 0, compactionStart()),
    row('compaction/start', 1, compactionStart({ turn: null, sourceCommandId: undefined })),
    row('compaction/end', 2, compactionEnd()),
    row('compaction/end', 3, compactionEnd({ error: undefined, sourceCommandId: 'private-end-command-id' })),
    row('session/end-seed', 4, { inherited: true }),
    row('session/end-seed', 5, {}),
    row('session-log-deepseek/delivery-accepted', 6, deliveryAccepted()),
    row('session-log-deepseek/delivery-accepted', 7, deliveryAccepted({ sessionFormatVersion: undefined })),
  ])
  assert.deepEqual(projection, {
    markers: [
      { seq: 0, type: 'compaction/start' },
      { seq: 1, type: 'compaction/start' },
      { seq: 2, type: 'compaction/end' },
      { seq: 3, type: 'compaction/end' },
      { seq: 4, type: 'session/end-seed' },
      { seq: 5, type: 'session/end-seed' },
      { seq: 6, type: 'session-log-deepseek/delivery-accepted' },
      { seq: 7, type: 'session-log-deepseek/delivery-accepted' },
    ],
    rejectedTypes: [],
  })
  const output = JSON.stringify(projection)
  for (const privateValue of [
    'private-compaction-id', 'private-command-id', 'private-end-command-id', 'private compaction error',
    'private-session-id', '42', 'sessionFormatVersion', 'inherited',
  ]) assert.equal(output.includes(privateValue), false)
})

test('a malformed row rejects every marker of its own catalogued type', () => {
  const projection = projectDshKnownMarkers([
    row('compaction/start', 0, compactionStart()),
    row('compaction/start', 1, compactionStart({ turn: '3' })),
    row('compaction/end', 2, compactionEnd()),
    row('compaction/end', 3, compactionEnd({ error: false })),
    row('session/end-seed', 4, { inherited: true }),
    row('session/end-seed', 5, { inherited: false }),
    row('session-log-deepseek/delivery-accepted', 6, deliveryAccepted()),
    row('session-log-deepseek/delivery-accepted', 7, deliveryAccepted({ throughSeq: '42' })),
    row('team/message/delivered', 8, delivered()),
  ])
  assert.deepEqual(projection, {
    markers: [{ seq: 8, type: 'team/message/delivered' }],
    rejectedTypes: [
      'compaction/start',
      'compaction/end',
      'session/end-seed',
      'session-log-deepseek/delivery-accepted',
    ],
  })
})

test('unknown envelope or data fields and missing required fields stay opaque by type', () => {
  const projection = projectDshKnownMarkers([
    row('compaction/start', 0, compactionStart()),
    row('compaction/start', 1, compactionStart({ unknown: true })),
    row('compaction/end', 2, compactionEnd()),
    row('compaction/end', 3, { compactionId: 'private-id', error: 'private error' }),
    row('session/end-seed', 4, {}),
    row('session/end-seed', 5, {}, { sourceEventSeqs: [] }),
    row('session-log-deepseek/delivery-accepted', 6, deliveryAccepted()),
    row('session-log-deepseek/delivery-accepted', 7, deliveryAccepted({ unknown: 'private' })),
  ])
  assert.deepEqual(projection, {
    markers: [],
    rejectedTypes: [
      'compaction/start',
      'compaction/end',
      'session/end-seed',
      'session-log-deepseek/delivery-accepted',
    ],
  })
})

test('schema marker projection preserves strict integer event time validation', () => {
  assert.deepEqual(projectDshKnownMarkers([
    row('compaction/start', 0, compactionStart(), { time: 1.5 }),
    row('team/member', 1, member()),
  ]), {
    markers: [{ seq: 1, type: 'team/member' }],
    rejectedTypes: ['compaction/start'],
  })
})

test('audited DSH prune, goal, descriptor, and task variants project only native type and seq', () => {
  const projection = projectDshKnownMarkers([
    surfaceAppend('system/message', 0),
    surfaceAppend('developer/message', 1),
    surfaceAppend('tool/result', 2),
    surfaceReplace('system/message', 3, 0, 1, [0, 1]),
    row('compaction/prune', 4, prune({ shadowedRange: { start: 2, end: 2 }, shadowedSeqs: [2] })),
    surfaceReplace('tool/result', 5, 2, 2, [2]),
    row('goal/change', 6, goalSnapshotChange()),
    row('goal/change', 7, goalSnapshotChange({
      operation: 'edit',
      goal: {
        id: 'private-edited-goal-id',
        revision: 3,
        objective: 'private edited objective',
        phase: 'active',
        maxGoalRounds: 10,
      },
    })),
    row('goal/change', 8, goalClearChange()),
    row('subagent/descriptor', 9, continuableDescriptor()),
    row('subagent/descriptor', 10, continuableDescriptor({ toolFilter: { deny: [] } })),
    row('subagent/descriptor', 11, oneShotDescriptor()),
    row('subagent/descriptor', 12, oneShotDescriptor({ label: undefined })),
    row('team/task', 13, teamTask()),
    row('team/task', 14, teamTask({
      task: {
        id: 'private unowned task', revision: 5, subject: 'private subject', description: 'private description',
        status: 'pending', blockedBy: [], writeScopes: [],
      },
    })),
  ])
  assert.deepEqual(projection, {
    markers: [
      { seq: 4, type: 'compaction/prune' },
      { seq: 6, type: 'goal/change' },
      { seq: 7, type: 'goal/change' },
      { seq: 8, type: 'goal/change' },
      { seq: 9, type: 'subagent/descriptor' },
      { seq: 10, type: 'subagent/descriptor' },
      { seq: 11, type: 'subagent/descriptor' },
      { seq: 12, type: 'subagent/descriptor' },
      { seq: 13, type: 'team/task' },
      { seq: 14, type: 'team/task' },
    ],
    rejectedTypes: [],
  })
  const output = JSON.stringify(projection)
  for (const privateValue of [
    'private-goal-id', 'private objective text', 'private-code', 'private blocked reason',
    'private-cleared-goal-id', 'private subagent label', 'private model', 'private allowed tool',
    'private one-shot provider', 'private task team id', 'private task description', 'private owner name',
    'private write scope', '321',
  ]) assert.equal(output.includes(privateValue), false)
})

test('malformed audited DSH event variants reject all markers of their type only', () => {
  const badGoal = goalSnapshotChange({
    goal: {
      id: 'private-id', revision: 1, objective: 'private text', phase: 'blocked', maxGoalRounds: 3,
      blockedReason: { code: 'private-code', message: 'private reason', extra: true },
    },
  })
  const badContinuable = continuableDescriptor({ toolFilter: { allow: ['read'], deny: [3] } })
  const badOneShot = oneShotDescriptor({ unexpected: 'private extra' })
  const badTask = teamTask({
    task: {
      id: 'private task', revision: 1, subject: 'private subject', description: 'private description',
      status: 'in_progress', ownerId: null, blockedBy: [], writeScopes: [],
    },
  })
  const projection = projectDshKnownMarkers([
    surfaceAppend('tool/result', 0),
    row('compaction/prune', 1, { shadowedRange: { start: 0, end: 0 }, shadowedSeqs: [0], shadowedTokenCount: 3 }),
    surfaceReplace('tool/result', 2, 0, 0, [0]),
    surfaceAppend('tool/result', 3),
    row('compaction/prune', 4, { shadowedRange: { start: 3, end: 3 }, shadowedSeqs: [3], shadowedTokenCount: 1 }),
    surfaceReplace('tool/result', 5, 2, 2, [2]),
    row('goal/change', 6, goalSnapshotChange()),
    row('goal/change', 7, badGoal),
    row('subagent/descriptor', 8, continuableDescriptor()),
    row('subagent/descriptor', 9, badContinuable),
    row('subagent/descriptor', 10, oneShotDescriptor()),
    row('subagent/descriptor', 11, badOneShot),
    row('team/task', 12, teamTask()),
    row('team/task', 13, badTask),
    row('team/message/delivered', 14, delivered()),
  ])
  assert.deepEqual(projection, {
    markers: [{ seq: 14, type: 'team/message/delivered' }],
    rejectedTypes: ['compaction/prune', 'goal/change', 'subagent/descriptor', 'team/task'],
  })
})

test('prune SessionSeq fields reject negative and fractional positions', () => {
  for (const data of [
    { shadowedRange: { start: 0.5, end: 0 }, shadowedSeqs: [0], shadowedTokenCount: 2 },
    { shadowedRange: { start: 0, end: 0 }, shadowedSeqs: [-1], shadowedTokenCount: 2 },
  ]) {
    assert.deepEqual(projectDshKnownMarkers([
      surfaceAppend('system/message', 0),
      row('compaction/prune', 1, data),
      surfaceReplace('tool/result', 2, 0, 0, [0]),
    ]), {
      markers: [],
      rejectedTypes: ['compaction/prune'],
    })
  }
})
