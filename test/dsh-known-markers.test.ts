import { test } from 'node:test'
import assert from 'node:assert/strict'

import { projectDshTeamMarkers } from '../src/adapters/dsh-known-markers.ts'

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

test('DSH team markers recognize exact v2 roster/mailbox shapes and discard payload values', () => {
  const projection = projectDshTeamMarkers([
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
  assert.deepEqual(projectDshTeamMarkers([row('team/message/queued', 4, queued())]), {
    markers: [{ seq: 4, type: 'team/message/queued' }],
    rejectedTypes: [],
  })
  assert.deepEqual(projectDshTeamMarkers([row('team/message/delivered', 7, delivered())]), {
    markers: [{ seq: 7, type: 'team/message/delivered' }],
    rejectedTypes: [],
  })
})

test('malformed team/member rows reject every member marker but not independent message types', () => {
  const malformed = member({ extra: 'unknown' })
  const invalidNested = member({ member: { ...member()['member'] as object, phase: 'running' } })
  const projection = projectDshTeamMarkers([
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
  const projection = projectDshTeamMarkers([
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
  const projection = projectDshTeamMarkers([
    row('team/message/delivered', 0, delivered()),
    row('team/message/delivered', 1, delivered({ extra: true })),
    row('team/message/delivered', 2, delivered(), { surfaceOp: 'append' }),
  ])
  assert.deepEqual(projection, {
    markers: [],
    rejectedTypes: ['team/message/delivered'],
  })
  const badEnvelope = projectDshTeamMarkers([
    row('team/message/delivered', 0, delivered(), { surfaceOp: 'append' }),
  ])
  assert.deepEqual(badEnvelope, { markers: [], rejectedTypes: ['team/message/delivered'] })
})

test('invalid source ordering or malformed JSON disables all team projections', () => {
  assert.deepEqual(projectDshTeamMarkers([
    row('team/member', 2, member()),
    row('team/message/queued', 1, queued()),
  ]), {
    markers: [],
    rejectedTypes: ['team/member', 'team/message/queued', 'team/message/delivered'],
  })
  assert.deepEqual(projectDshTeamMarkers([
    row('team/member', 0, member()),
    '{not-json',
  ]), {
    markers: [],
    rejectedTypes: ['team/member', 'team/message/queued', 'team/message/delivered'],
  })
})
