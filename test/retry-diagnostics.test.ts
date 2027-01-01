import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildIndex, extendIndex, seek } from '../src/projector.ts'
import { createRetryIndex, feedRetryEvent, queryRetries } from '../src/retry-diagnostics.ts'
import type { Event } from '../src/schema.ts'

function retry(seq: number, phase = 'scheduled', changes: Record<string, unknown> = {}, envelope: Partial<Event> = {}): Event {
  return {
    v: 1, seq, t: seq * 10, run: 'r', session: 's', agent: 'lead', kind: 'llm.retry',
    data: { phase, retryId: 'retry-a', retry: 1, source: { runtime: 'dsh', type: phase === 'scheduled' ? 'llm/retry' : 'llm/retry-started', seq, turn: 1, step: 2 }, ...changes },
    ...envelope,
  }
}

function activity(seq: number, kind = 'message', envelope: Partial<Event> = {}): Event {
  return {
    v: 1, seq, t: seq * 10, run: 'r', session: 's', agent: 'lead', kind: 'llm.activity',
    data: { activity: kind, source: { runtime: 'dsh', type: `assistant/${kind}`, seq, turn: 1, step: 2 } },
    ...envelope,
  }
}

function index(events: Event[]) {
  const ix = createRetryIndex()
  for (const event of events) feedRetryEvent(ix, event)
  return ix
}

test('精确配对保留三阶段证据，attempt 只表示观察到活动', () => {
  const ix = index([
    retry(10, 'scheduled', { provider: 'p', maxRetries: 3, delayMs: 1200, mode: 'auto', policyKey: 'network', failure: { message: 'busy', code: 'overloaded', status: 503 } }),
    retry(11, 'started'), activity(12, 'attempt'), activity(13),
  ])
  const result = queryRetries(ix)
  assert.equal(result.total, 1)
  assert.deepEqual(result.records.map(({ id, ...record }) => record), [{
    session: 's', agent: 'lead', turn: 1, step: 2, retryId: 'retry-a', retry: 1, maxRetries: 3,
    provider: 'p', mode: 'auto', policyKey: 'network', delayMs: 1200,
    failure: { message: 'busy', code: 'overloaded', status: 503 }, status: 'activity_observed', issues: [],
    scheduled: { seq: 10, t: 100, sourceSeq: 10, type: 'llm/retry' },
    started: { seq: 11, t: 110, sourceSeq: 11, type: 'llm/retry-started' },
    activity: { seq: 12, t: 120, sourceSeq: 12, type: 'assistant/attempt', activity: 'attempt' },
  }])
  assert.ok(result.records[0]!.id)
})

test('回放只使用当前可见证据和错误，ID 在阶段推进时稳定', () => {
  const ix = index([retry(10), retry(11, 'started', { failure: { message: 'future secret' } }), activity(12)])
  assert.deepEqual(queryRetries(ix, { at: 99 }), { total: 0, records: [] })
  const scheduled = queryRetries(ix, { at: 100 }).records[0]!
  assert.equal(scheduled.status, 'scheduled')
  assert.equal(scheduled.started, undefined)
  assert.equal(scheduled.activity, undefined)
  assert.equal(scheduled.failure, undefined)
  assert.equal(queryRetries(ix, { at: 110 }).records[0]!.status, 'started')
  assert.equal(queryRetries(ix).records[0]!.id, scheduled.id)
  assert.equal(JSON.stringify(queryRetries(ix, { at: 100 })).includes('future secret'), false)
})

test('缺少关键配对字段和原生序号时不建立确定关系', () => {
  for (const field of ['retryId', 'retry', 'turn', 'step', 'seq']) {
    const first = retry(10)
    const second = retry(11, 'started')
    for (const event of [first, second]) {
      if (field === 'retryId' || field === 'retry') delete event.data[field]
      else delete (event.data['source'] as Record<string, unknown>)[field]
    }
    const result = queryRetries(index([first, second, activity(12)]))
    assert.ok(result.records.length > 0)
    for (const record of result.records) {
      assert.equal(record.status, 'incomplete', field)
      assert.ok(record.issues.length > 0, field)
      assert.equal(record.activity, undefined, field)
    }
  }
})

test('started-only、重复阶段和调度不早于启动均报告不完整', () => {
  for (const events of [
    [retry(11, 'started')],
    [retry(10), retry(11), retry(12, 'started'), activity(13)],
    [retry(10), retry(11, 'started'), retry(12, 'started'), activity(13)],
    [retry(12), retry(11, 'started'), activity(13)],
    [retry(10), retry(11, 'started', {}, { data: { phase: 'started', retryId: 'retry-a', retry: 1, source: { runtime: 'dsh', type: 'llm/retry-started', seq: 10, turn: 1, step: 2 } } })],
  ]) {
    const record = queryRetries(index(events)).records[0]!
    assert.equal(record.status, 'incomplete')
    assert.ok(record.issues.length > 0)
    assert.equal(record.activity, undefined)
  }
})

test('run、session、turn、step、retry 均参与隔离，显示名相同也不跨会话配对', () => {
  for (const field of ['run', 'session', 'turn', 'step', 'retry']) {
    const first = retry(10)
    const second = retry(11, 'started')
    if (field === 'run' || field === 'session') second[field] = 'other'
    else if (field === 'retry') second.data['retry'] = 2
    else (second.data['source'] as Record<string, unknown>)[field] = 9
    const records = queryRetries(index([first, second])).records
    assert.equal(records.length, 2, field)
    assert.ok(records.some((r) => r.status === 'scheduled'), field)
    assert.ok(records.some((r) => r.status === 'incomplete'), field)
  }
})

test('同时间戳按原生 seq 取启动后的下一活动，输入顺序不会改变因果关系', () => {
  const events = [activity(9), activity(13), retry(11, 'started'), activity(12), retry(10)].map((e) => ({ ...e, t: 100 }))
  const record = queryRetries(index(events)).records[0]!
  assert.equal(record.status, 'activity_observed')
  assert.equal(record.activity!.sourceSeq, 12)
})

test('活动必须处于相同会话、turn、step，旧活动不能当作重试后活动', () => {
  const wrongTurn = activity(14)
  ;(wrongTurn.data['source'] as Record<string, unknown>)['turn'] = 3
  const wrongStep = activity(15)
  ;(wrongStep.data['source'] as Record<string, unknown>)['step'] = 3
  const ix = index([activity(9), retry(10), retry(11, 'started'), activity(12, 'message', { session: 'child' }), wrongTurn, wrongStep])
  assert.equal(queryRetries(ix).records[0]!.status, 'started')
  assert.equal(queryRetries(ix).records[0]!.activity, undefined)
})

test('下一次调度截断前一次活动窗口，limit 不截断参与关联的事件', () => {
  const ix = index([retry(10), retry(11, 'started'), retry(12, 'scheduled', { retryId: 'retry-b', retry: 2 }), retry(13, 'started', { retryId: 'retry-b', retry: 2 }), activity(14)])
  const result = queryRetries(ix)
  assert.deepEqual(result.records.map((r) => [r.retryId, r.status, r.activity?.sourceSeq]), [['retry-b', 'activity_observed', 14], ['retry-a', 'started', undefined]])
  assert.equal(queryRetries(ix, { limit: 1 }).total, 2)
  assert.equal(queryRetries(ix, { limit: 1 }).records[0]!.activity!.sourceSeq, 14)
  assert.equal(queryRetries(ix, { session: 'unknown' }).total, 0)
})

test('重复原生活动序号导致下一活动不唯一，保持不完整且不自动挑选', () => {
  const duplicate = activity(13, 'attempt')
  ;(duplicate.data['source'] as Record<string, unknown>)['seq'] = 12
  const record = queryRetries(index([retry(10), retry(11, 'started'), activity(12), duplicate])).records[0]!
  assert.equal(record.status, 'incomplete')
  assert.equal(record.activity, undefined)
  assert.ok(record.issues.length > 0)
})

test('全量与各分段增量保留手工预期，诊断事件不改变工具成败与 agent 状态', () => {
  const events = [retry(10), retry(11, 'started'), activity(12), retry(13, 'scheduled', { retryId: 'b', retry: 2 }), retry(14, 'started', { retryId: 'b', retry: 2 })]
  const full = buildIndex(events)
  assert.deepEqual(queryRetries(full.agg.retries).records.map((r) => [r.retryId, r.status]), [['b', 'started'], ['retry-a', 'activity_observed']])
  for (let split = 0; split <= events.length; split++) {
    const incremental = extendIndex(buildIndex(events.slice(0, split)), events.slice(split))
    assert.deepEqual(queryRetries(incremental.agg.retries), queryRetries(full.agg.retries))
    assert.deepEqual(queryRetries(incremental.agg.retries, { at: 100 }), queryRetries(full.agg.retries, { at: 100 }))
  }
  const state = seek(full, full.duration)
  assert.equal(state.stats.toolSuccesses, 0)
  assert.equal(state.stats.toolFails, 0)
  assert.equal(state.agents['s']!.state, 'idle')
})

test('索引不保留 activity 正文、prompt、stream 或非 DSH 事件', () => {
  const event = activity(12)
  Object.assign(event.data, { stream: 'private stream', prompt: 'private prompt', message: { content: 'private body' } })
  const wrongRuntime = retry(15)
  ;(wrongRuntime.data['source'] as Record<string, unknown>)['runtime'] = 'other'
  const ix = index([retry(10), retry(11, 'started'), event, wrongRuntime])
  assert.equal(queryRetries(ix).total, 1)
  assert.equal(JSON.stringify(ix).includes('private'), false)
})

test('真实量级查询按会话步骤索引活动，不随重试数乘活动数增长', () => {
  const ix = createRetryIndex()
  let apiSeq = 0
  let sourceSeq = 0
  for (let retryNumber = 1; retryNumber <= 2_800; retryNumber++) {
    feedRetryEvent(ix, retry(sourceSeq++, 'scheduled', { retryId: `r-${retryNumber}`, retry: retryNumber }, { seq: apiSeq++ }))
    feedRetryEvent(ix, retry(sourceSeq++, 'started', { retryId: `r-${retryNumber}`, retry: retryNumber }, { seq: apiSeq++ }))
  }
  for (let i = 0; i < 40_000; i++) {
    feedRetryEvent(ix, activity(sourceSeq++, 'message', { seq: apiSeq++ }))
  }
  const start = performance.now()
  const result = queryRetries(ix)
  const elapsed = performance.now() - start
  assert.equal(result.total, 2_800)
  assert.equal(result.records.filter((record) => record.status === 'activity_observed').length, 1)
  assert.ok(elapsed < 1_000, `40k activities and 2.8k retries took ${elapsed.toFixed(1)}ms`)
})
