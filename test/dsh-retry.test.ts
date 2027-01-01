import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { dshAdapter } from '../src/adapters/dsh.ts'
import { analyzeReliabilitySession } from '../src/reliability.ts'
import { decodeSessionEvents } from '../src/session-source.ts'
import { buildIndex } from '../src/projector.ts'
import { queryRetries } from '../src/retry-diagnostics.ts'
import { cacheKey, readEvents } from '../src/event-cache.ts'
import { DEFAULT_SNAPSHOT_QUERY, readSnapshot } from '../src/snapshot-cache.ts'
import { createDiagnostics } from '../src/diagnostics.ts'
import type { Draft, Event } from '../src/schema.ts'
import type { SourceSession } from '../src/sources.ts'

const t0 = 1_700_000_000_000
const row = (type: string, seq: unknown, data: Record<string, unknown>) => ({ type, seq, time: t0 + Number(seq || 0), data })

function adapt(rows: unknown[]): Draft[] {
  const drafts: Draft[] = []
  const adapter = dshAdapter.create({ runtime: 'dsh', session: 's', agent: 'lead' }, (d) => drafts.push(d))
  adapter.onLine(JSON.stringify({ type: 'session', version: 4, id: 's', createdAt: t0 }))
  for (const event of rows) adapter.onLine(JSON.stringify(event))
  return drafts
}

test('DSH retry 保留有效字段与原生来源，两个 phase 不落成 raw', () => {
  const drafts = adapt([
    row('llm/retry', 10, { turn: 0, step: 2, retryId: 'r', retry: 1, maxRetries: 3, provider: 'p', mode: 'm', policyKey: 'k', delayMs: 800, failure: { message: 'busy', code: 'E_BUSY', status: 503, secret: 'discard' } }),
    row('llm/retry-started', 11, { turn: 0, step: 2, retryId: 'r', retry: 1 }),
  ])
  assert.deepEqual(drafts.filter((d) => d.kind === 'llm.retry'), [
    { kind: 'llm.retry', sourceSeq: 10, t: 10, data: { phase: 'scheduled', retryId: 'r', retry: 1, maxRetries: 3, provider: 'p', mode: 'm', policyKey: 'k', delayMs: 800, failure: { message: 'busy', code: 'E_BUSY', status: 503 }, source: { runtime: 'dsh', type: 'llm/retry', seq: 10, turn: 0, step: 2 } } },
    { kind: 'llm.retry', sourceSeq: 11, t: 11, data: { phase: 'started', retryId: 'r', retry: 1, source: { runtime: 'dsh', type: 'llm/retry-started', seq: 11, turn: 0, step: 2 } } },
  ])
  assert.equal(drafts.some((d) => d.kind === 'raw'), false)
})

test('DSH tool call/result 保留原生 sourceSeq 供逐事件可靠性 oracle 对照', () => {
  const drafts = adapt([
    row('tool/call', 20, { turn: 0, step: 2, callId: 'c', name: 'bash', arguments: '{}' }),
    row('tool/result', 21, { turn: 0, step: 2, message: { toolCallId: 'c', isError: true, content: 'redacted' } }),
  ])
  assert.deepEqual(drafts.filter((draft) => draft.kind === 'tool.call' || draft.kind === 'tool.result').map((draft) => [draft.kind, draft.sourceSeq]), [
    ['tool.call', 20],
    ['tool.result', 21],
  ])
})

test('无效 retry 字段不填默认值，source 只保留非负安全整数', () => {
  const invalid = adapt([row('llm/retry', -1, { turn: 1.5, step: Number.MAX_SAFE_INTEGER + 1, retryId: 7, retry: '1', maxRetries: -1, provider: {}, mode: false, policyKey: [], delayMs: -2, failure: { message: {}, code: [], status: '503' } })])
  assert.deepEqual(invalid.find((d) => d.kind === 'llm.retry')!.data, { phase: 'scheduled', source: { runtime: 'dsh', type: 'llm/retry' } })
})

test('assistant 每条源记录至多一个 activity，工具块消息与 attempt 也保留', () => {
  const drafts = adapt([
    row('assistant/message', 12, { turn: 1, step: 2, message: { content: [{ type: 'text', text: 'one' }, { type: 'text', text: 'two' }] }, usage: { inputTokens: 4 } }),
    row('assistant/message', 13, { turn: 1, step: 2, message: { content: [{ type: 'tool-call', arguments: 'private arguments' }] } }),
    row('assistant/attempt', 14, { turn: 1, step: 2, stream: 'private stream', prompt: 'private prompt' }),
  ])
  assert.deepEqual(drafts.filter((d) => d.kind === 'llm.activity').map((d) => d.data), [
    { activity: 'message', source: { runtime: 'dsh', type: 'assistant/message', seq: 12, turn: 1, step: 2 } },
    { activity: 'message', source: { runtime: 'dsh', type: 'assistant/message', seq: 13, turn: 1, step: 2 } },
    { activity: 'attempt', source: { runtime: 'dsh', type: 'assistant/attempt', seq: 14, turn: 1, step: 2 } },
  ])
  assert.equal(drafts.filter((d) => d.kind === 'message.agent').length, 2)
  assert.equal(drafts.filter((d) => d.kind === 'usage').length, 1)
  assert.equal(JSON.stringify(drafts).includes('private'), false)
})

test('完整 schema 的 compaction summary 保留活动事实，但不归给无关 retry step', () => {
  const drafts = adapt([
    row('llm/retry', 10, { turn: 1, step: 2, retryId: 'r', retry: 1, maxRetries: 2, provider: 'test' }),
    row('llm/retry-started', 11, { turn: 1, step: 2, retryId: 'r', retry: 1, maxRetries: 2, provider: 'test' }),
    row('compaction/summary', 12, {
      compactionId: 'compact-r',
      summary: [{ type: 'text', text: 'redacted summary' }],
      shadowedRange: { start: 1, end: 9 },
      shadowedSeqs: [1, 2, 3],
      shadowedTokenCount: 100,
      provider: 'test',
      model: 'test-model',
      rawOutput: [{ type: 'text', text: 'redacted model output' }],
      llmStreamCall: true,
    }),
  ])
  const events: Event[] = drafts.map((draft, seq) => ({
    v: 1,
    seq,
    t: typeof draft.t === 'number' ? draft.t : seq,
    run: 's',
    session: 's',
    agent: 'lead',
    kind: draft.kind,
    ...(draft.sourceSeq === undefined ? {} : { sourceSeq: draft.sourceSeq }),
    ...(draft.call === undefined ? {} : { call: draft.call }),
    data: draft.data ?? {},
  }))
  const patterns = analyzeReliabilitySession({
    runtime: 'dsh', sessionId: 's', file: '<synthetic>', partial: false, events,
    diagnostics: { rawEvents: 0, truncatedEvents: 0, issues: [] },
  })
  assert.equal(patterns.some((pattern) => pattern.kind === 'retry_started_no_activity'), true, 'summary has no turn/step, so it cannot satisfy this retry-specific activity check')
  const activity = events.find((event) => event.kind === 'llm.activity')
  assert.equal(activity?.sourceSeq, 12)
  assert.equal(activity?.data['activity'], 'message')
})

test('子会话合并保留 retry/activity 原生 seq，父子同 ID 不配对', () => {
  const root = mkdtempSync(join(tmpdir(), 'bb-retry-child-'))
  try {
    const parentDir = join(root, 'session-parent')
    const childDir = join(root, 'child')
    mkdirSync(parentDir)
    mkdirSync(childDir)
    const header = { type: 'session', version: 4, createdAt: t0 }
    const parentRows = [header, row('subagent/catalog', 1, { childId: 'child', label: 'lead' }), row('llm/retry', 10, { turn: 1, step: 2, retryId: 'r', retry: 1 })]
    const childRows = [header, row('llm/retry-started', 11, { turn: 1, step: 2, retryId: 'r', retry: 1 }), row('assistant/message', 12, { turn: 1, step: 2, message: { content: [] } })]
    const file = join(parentDir, 'session.v4.jsonl')
    writeFileSync(file, parentRows.map((r) => JSON.stringify(r)).join('\n') + '\n')
    writeFileSync(join(childDir, 'session.v4.jsonl'), childRows.map((r) => JSON.stringify(r)).join('\n') + '\n')
    const source: SourceSession = { runtime: 'dsh', adapter: 'dsh', sessionId: 'parent', project: 'synthetic', file, format: 'jsonl', size: 0, mtime: 0 }
    const events = decodeSessionEvents(source, true)
    assert.equal(events.filter((e) => e.kind === 'llm.retry').length, 2)
    const childActivity = events.find((e) => e.kind === 'llm.activity')!
    assert.equal((childActivity.data['source'] as Record<string, unknown>)['seq'], 12)
    assert.equal(childActivity.session, 'session-child')
    assert.notEqual(childActivity.seq, 12)
    assert.deepEqual(queryRetries(buildIndex(events).agg.retries).records.map((r) => [r.session, r.status]), [['session-child', 'incomplete'], ['parent', 'scheduled']])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('旧 v6 事件与首屏缓存失效，不能吞掉新重试证据', () => {
  const root = mkdtempSync(join(tmpdir(), 'bb-retry-cache-'))
  const oldEvents = process.env['BLACKBOX_EVENT_CACHE']
  const oldSnapshots = process.env['BLACKBOX_SNAPSHOT_CACHE']
  process.env['BLACKBOX_EVENT_CACHE'] = root
  process.env['BLACKBOX_SNAPSHOT_CACHE'] = root
  try {
    const source: SourceSession = { runtime: 'dsh', adapter: 'dsh', sessionId: 's', project: 'synthetic', file: join(root, 'synthetic'), format: 'jsonl', size: 0, mtime: 0 }
    const opts = { full: true, tailBytes: 0 }
    const event = { v: 1, seq: 0, t: 0, run: 'r', session: 's', agent: 'a', kind: 'raw', data: {} }
    writeFileSync(join(root, `${cacheKey(source, opts)}.json.gz`), gzipSync(JSON.stringify({ v: 6, events: [event], diagnostics: createDiagnostics(false) })))
    writeFileSync(join(root, `${cacheKey(source, opts, 'snapshot')}.json.gz`), gzipSync(JSON.stringify({ v: 6, duration: 0, query: DEFAULT_SNAPSHOT_QUERY, meta: {}, series: { buckets: [] }, spans: { spans: [] }, state: {}, events: { events: [event] } })))
    assert.equal(readEvents(source, opts), undefined)
    assert.equal(readSnapshot(source, opts), undefined)
  } finally {
    if (oldEvents === undefined) delete process.env['BLACKBOX_EVENT_CACHE']
    else process.env['BLACKBOX_EVENT_CACHE'] = oldEvents
    if (oldSnapshots === undefined) delete process.env['BLACKBOX_SNAPSHOT_CACHE']
    else process.env['BLACKBOX_SNAPSHOT_CACHE'] = oldSnapshots
    rmSync(root, { recursive: true, force: true })
  }
})
