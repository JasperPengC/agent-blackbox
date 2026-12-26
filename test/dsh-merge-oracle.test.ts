import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { RetryRecord } from '../src/retry-diagnostics.ts'
import type { Event } from '../src/schema.ts'
import {
  countMergedRecordMismatches,
  countRetryMergeMismatches,
  expectedMergedRecord,
  retrySourcesFromRawRows,
} from '../scripts/dsh-merge-oracle.ts'

function rawRetry(owner: string, type: string, seq: number, data: Record<string, unknown> = {}, run = owner): Event {
  return {
    v: 1,
    seq,
    t: seq,
    run,
    session: owner,
    agent: 'agent',
    kind: 'llm.retry',
    data: {
      phase: type === 'llm/retry' ? 'scheduled' : 'started',
      retryId: 'retry-a',
      retry: 2,
      source: { runtime: 'dsh', type, seq, turn: 4, step: 5 },
      ...data,
    },
  }
}

function retryRecord(owner: string): RetryRecord {
  return {
    id: 'retry-a',
    session: owner,
    agent: 'agent',
    retryId: 'retry-a',
    retry: 2,
    turn: 4,
    step: 5,
    status: 'activity_observed',
    issues: [],
    scheduled: { seq: 0, t: 0, sourceSeq: 10, type: 'llm/retry' },
    started: { seq: 1, t: 1, sourceSeq: 11, type: 'llm/retry-started' },
    activity: { seq: 2, t: 2, sourceSeq: 12, type: 'assistant/attempt', activity: 'attempt' },
  }
}

function retryEvidence(owner: string, run = 'parent-run'): Event[] {
  const events: Event[] = [
    rawRetry(owner, 'llm/retry', 10, {}, run),
    rawRetry(owner, 'llm/retry-started', 11, { phase: 'started' }, run),
    {
      v: 1,
      seq: 2,
      t: 2,
      run,
      session: owner,
      agent: 'agent',
      kind: 'llm.activity',
      data: { activity: 'attempt', source: { runtime: 'dsh', type: 'assistant/attempt', seq: 12 } },
    },
  ]
  return events.map((event, seq) => ({ ...event, seq }))
}

test('raw retry oracle 保留精确 owner、source identity 和 retry key', () => {
  const expected = retrySourcesFromRawRows('parent-run', 'session-child', [
    { type: 'llm/retry', seq: 10, data: { retryId: 'retry-a', retry: 2, turn: 4, step: 5 } },
    { type: 'llm/retry-started', seq: 11, data: { retryId: 'retry-a', retry: 2, turn: 4, step: 5 } },
  ])
  assert.equal(countRetryMergeMismatches(expected, [
    rawRetry('session-child', 'llm/retry', 10, {}, 'parent-run'),
    rawRetry('session-child', 'llm/retry-started', 11, { phase: 'started' }, 'parent-run'),
  ]), 0)
})

test('raw retry oracle 检出子 evidence 丢失、重复、owner、runtime、phase、seq 和 key 变异', () => {
  const expected = retrySourcesFromRawRows('parent-run', 'session-child', [
    { type: 'llm/retry', seq: 10, data: { retryId: 'retry-a', retry: 2, turn: 4, step: 5 } },
  ])
  const original = rawRetry('session-child', 'llm/retry', 10, {}, 'parent-run')
  assert.equal(countRetryMergeMismatches(expected, []), 1)
  assert.equal(countRetryMergeMismatches(expected, [original, original]), 1)
  for (const event of [
    { ...original, session: 'child' },
    { ...original, run: 'wrong-run' },
    { ...original, data: { ...original.data, source: { ...original.data['source'] as object, runtime: undefined } } },
    { ...original, data: { ...original.data, phase: 'started' } },
    { ...original, data: { ...original.data, source: { ...original.data['source'] as object, seq: 11 } } },
    { ...original, data: { ...original.data, retryId: 'retry-b' } },
  ]) {
    assert.ok(countRetryMergeMismatches(expected, [event]) > 0)
  }
})

test('full merge oracle 比较完整 record multiset、key、status、phase evidence 与 owner', () => {
  const direct = retryRecord('child')
  const expected = [expectedMergedRecord(direct, 'parent-run', 'session-child')]
  const actual = retryRecord('session-child')
  const events = retryEvidence('session-child')
  assert.equal(countMergedRecordMismatches(expected, [actual], events), 0)
  assert.equal(countMergedRecordMismatches(expected, [], events), 1)
  assert.equal(countMergedRecordMismatches(expected, [actual, actual], events), 1)

  const changed = [
    { ...actual, retryId: 'retry-b' },
    { ...actual, retry: 3 },
    { ...actual, turn: 6 },
    { ...actual, step: 7 },
    { ...actual, status: 'started' as const },
    { ...actual, session: 'child' },
    { ...actual, started: { ...actual.started!, sourceSeq: 99 } },
    { ...actual, activity: { ...actual.activity!, type: 'assistant/message' } },
  ]
  for (const mutated of changed) {
    assert.ok(countMergedRecordMismatches(expected, [mutated], events) > 0)
  }

  const noRuntime = events.map((event) => event.kind === 'llm.retry'
    ? { ...event, data: { ...event.data, source: { ...event.data['source'] as object, runtime: undefined } } }
    : event)
  assert.ok(countMergedRecordMismatches(expected, [actual], noRuntime) > 0)
  for (const source of [
    { runtime: undefined },
    { type: 'assistant/message' },
    { seq: 99 },
  ]) {
    const mutatedEvidence = events.map((event) => event.kind === 'llm.activity'
      ? { ...event, data: { ...event.data, source: { ...event.data['source'] as object, ...source } } }
      : event)
    assert.ok(countMergedRecordMismatches(expected, [actual], mutatedEvidence) > 0)
  }
  const wrongOwner = events.map((event) => event.kind === 'llm.activity' ? { ...event, session: 'child' } : event)
  assert.ok(countMergedRecordMismatches(expected, [actual], wrongOwner) > 0)
  const wrongRun = events.map((event) => ({ ...event, run: 'wrong-run' }))
  assert.ok(countMergedRecordMismatches(expected, [actual], wrongRun) > 0)
})
