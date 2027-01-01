import { test } from 'node:test'
import assert from 'node:assert/strict'

import { projectDshContextMarkers } from '../src/adapters/dsh-context.ts'

const row = (type: string, seq: number, data: Record<string, unknown>, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ type, seq, time: seq + 100, data, ...extra })

const image = (id: string): Record<string, unknown> => ({ type: 'image', attachment: { id } })
const text = (value = 'safe'): Record<string, unknown> => ({ type: 'text', text: value })

test('DSH context: approval pairs project only phase and documented decision outcome', () => {
  const lines = [
    row('tool/call', 0, { turn: 1, step: 1, callId: 'private-call', name: 'bash', arguments: 'private args' }),
    row('approval/asked', 1, { id: 'private-approval', toolName: 'bash', callId: 'private-call', reason: 'private reason' }),
    row('approval/decided', 2, { id: 'private-approval', outcome: 'allowed-once' }),
  ]
  const projected = projectDshContextMarkers(lines, true)
  assert.deepEqual(projected, {
    markers: [
      { seq: 1, kind: 'approval', phase: 'asked' },
      { seq: 2, kind: 'approval', phase: 'decided', outcome: 'allowed-once' },
    ],
    rejectedFamilies: [],
  })
  assert.equal(JSON.stringify(projected).includes('private-'), false)
  assert.equal(JSON.stringify(projected).includes('private reason'), false)
})

test('DSH context: every official approval outcome is admitted; unknown values reject the whole family', () => {
  const outcomes = ['allowed-once', 'rejected', 'cancelled', 'unavailable']
  const valid: string[] = []
  outcomes.forEach((outcome, index) => {
    valid.push(row('approval/asked', index * 2, { id: `a${index}`, toolName: 'read' }))
    valid.push(row('approval/decided', index * 2 + 1, { id: `a${index}`, outcome }))
  })
  const projected = projectDshContextMarkers(valid, true)
  assert.deepEqual(projected.rejectedFamilies, [])
  assert.deepEqual(projected.markers.filter((marker) => marker.kind === 'approval' && marker.phase === 'decided')
    .map((marker) => marker.kind === 'approval' && marker.phase === 'decided' ? marker.outcome : undefined), outcomes)

  const invalid = projectDshContextMarkers([
    row('approval/asked', 0, { id: 'ok', toolName: 'read' }),
    row('approval/decided', 1, { id: 'ok', outcome: 'approved' }),
    row('approval/asked', 2, { id: 'also-ok', toolName: 'read' }),
    row('approval/decided', 3, { id: 'also-ok', outcome: 'rejected' }),
  ], true)
  assert.deepEqual(invalid, { markers: [], rejectedFamilies: ['approval'] })
})

test('DSH context: an orphaned or mismatched approval rejects all approval markers', () => {
  const projected = projectDshContextMarkers([
    row('tool/call', 0, { turn: 1, step: 1, callId: 'wrong-call', name: 'bash', arguments: '{}' }),
    row('approval/asked', 1, { id: 'private-id', toolName: 'bash', callId: 'missing-call' }),
    row('approval/decided', 2, { id: 'private-id', outcome: 'rejected' }),
  ], true)
  assert.deepEqual(projected, { markers: [], rejectedFamilies: ['approval'] })
})

test('DSH context: complete image targets preserve source seq and ordered indexes', () => {
  const lines = [
    row('user/message', 0, { id: 'u', role: 'user', source: { kind: 'user' }, content: [text(), image('private-image-1'), image('private-image-2')] }, { surfaceOp: 'append' }),
    row('assistant/message', 1, { turn: 1, step: 1, message: { role: 'assistant', content: [text()] } }, { surfaceOp: 'append' }),
    row('tool/result', 2, { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'c', content: [image('private-image-3')] } }, { surfaceOp: 'append' }),
    row('image/offload', 3, { targets: [{ seq: 0, imageIndexes: [0, 1] }, { seq: 2, imageIndexes: [0] }] }),
  ]
  const projected = projectDshContextMarkers(lines, true)
  assert.deepEqual(projected, {
    markers: [{
      seq: 3,
      kind: 'image-offload',
      targets: [{ seq: 0, imageIndexes: [0, 1] }, { seq: 2, imageIndexes: [0] }],
    }],
    rejectedFamilies: [],
  })
  assert.equal(JSON.stringify(projected).includes('private-image'), false)
})

test('DSH context: offloads to a replaced surface node reject the whole image family', () => {
  const lines = [
    row('user/message', 0, { id: 'u0', role: 'user', source: { kind: 'user' }, content: [image('private-image')] }, { surfaceOp: 'append' }),
    row('assistant/message', 1, { turn: 1, step: 1, message: { role: 'assistant', content: [text()] } }, { surfaceOp: 'append' }),
    row('user/message', 2, { id: 'u2', role: 'user', source: { kind: 'user' }, content: [image('private-image-2')] }, {
      surfaceOp: { op: 'replace', startSeq: 0, endSeq: 1 }, sourceEventSeqs: [0, 1],
    }),
    row('image/offload', 3, { targets: [{ seq: 0, imageIndexes: [0] }] }),
  ]
  assert.deepEqual(projectDshContextMarkers(lines, true), { markers: [], rejectedFamilies: ['image-offload'] })
})

test('DSH context: surface source references must be known, unique, and allowed for the event type', () => {
  const target = row('user/message', 0, { id: 'u', role: 'user', source: { kind: 'user' }, content: [image('private-image')] }, { surfaceOp: 'append' })
  const invalidAppendRef = [
    target,
    row('user/message', 1, { id: 'u2', role: 'user', source: { kind: 'user' }, content: [text()] }, { surfaceOp: 'append', sourceEventSeqs: [99] }),
    row('image/offload', 2, { targets: [{ seq: 0, imageIndexes: [0] }] }),
  ]
  assert.deepEqual(projectDshContextMarkers(invalidAppendRef, true), { markers: [], rejectedFamilies: ['image-offload'] })

  const assistantWithRefs = [
    target,
    row('assistant/message', 1, { turn: 1, step: 1, message: { role: 'assistant', content: [text()] } }, { surfaceOp: 'append', sourceEventSeqs: [0] }),
    row('image/offload', 2, { targets: [{ seq: 0, imageIndexes: [0] }] }),
  ]
  assert.deepEqual(projectDshContextMarkers(assistantWithRefs, true), { markers: [], rejectedFamilies: ['image-offload'] })
})

test('DSH context: unknown content block types reject image occurrence projection', () => {
  const lines = [
    row('user/message', 0, { id: 'u', role: 'user', source: { kind: 'user' }, content: [{ type: 'future-image-like-block' }, image('private-image')] }, { surfaceOp: 'append' }),
    row('image/offload', 1, { targets: [{ seq: 0, imageIndexes: [1] }] }),
  ]
  assert.deepEqual(projectDshContextMarkers(lines, true), { markers: [], rejectedFamilies: ['image-offload'] })
})

test('DSH context: duplicate, repeated, unordered, and out-of-range image indexes reject the image family', () => {
  const source = row('user/message', 0, { id: 'u', role: 'user', source: { kind: 'user' }, content: [image('one'), image('two')] }, { surfaceOp: 'append' })
  const malformedTargets = [
    [{ seq: 0, imageIndexes: [1, 1] }],
    [{ seq: 0, imageIndexes: [2] }],
    [{ seq: 0, imageIndexes: [1, 0] }],
    [{ seq: 0, imageIndexes: [0] }, { seq: 0, imageIndexes: [1] }],
  ]
  for (const targets of malformedTargets) {
    const result = projectDshContextMarkers([source, row('image/offload', 1, { targets })], true)
    assert.deepEqual(result, { markers: [], rejectedFamilies: ['image-offload'] })
  }
  const repeated = projectDshContextMarkers([
    source,
    row('image/offload', 1, { targets: [{ seq: 0, imageIndexes: [0] }] }),
    row('image/offload', 2, { targets: [{ seq: 0, imageIndexes: [0] }] }),
  ], true)
  assert.deepEqual(repeated, { markers: [], rejectedFamilies: ['image-offload'] })

  const alreadyProjected = projectDshContextMarkers([
    row('user/message', 0, { id: 'u', role: 'user', source: { kind: 'user' }, content: [{ ...image('old'), offloaded: true }] }, { surfaceOp: 'append' }),
    row('image/offload', 1, { targets: [{ seq: 0, imageIndexes: [0] }] }),
  ], true)
  assert.deepEqual(alreadyProjected, { markers: [], rejectedFamilies: ['image-offload'] })
})

test('DSH context: incomplete input never projects candidate families', () => {
  const projected = projectDshContextMarkers([
    row('approval/asked', 0, { id: 'private-id', toolName: 'read' }),
    row('approval/decided', 1, { id: 'private-id', outcome: 'cancelled' }),
    row('user/message', 2, { id: 'u', role: 'user', source: { kind: 'user' }, content: [image('private-image')] }, { surfaceOp: 'append' }),
    row('image/offload', 3, { targets: [{ seq: 2, imageIndexes: [0] }] }),
  ], false)
  assert.deepEqual(projected, { markers: [], rejectedFamilies: ['approval', 'image-offload'] })
})
