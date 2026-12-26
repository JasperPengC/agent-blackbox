import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { createRouter } from '../src/server.ts'
import { createDiagnostics } from '../src/diagnostics.ts'
import { buildIndex } from '../src/projector.ts'
import type { EventSource } from '../src/session-source.ts'
import type { Event } from '../src/schema.ts'

const root = mkdtempSync(join(tmpdir(), 'bb-retry-api-'))
process.env['DSH_SESSIONS_DIR'] = join(root, 'dsh')
process.env['CLAUDE_PROJECTS_DIR'] = join(root, 'claude')
process.env['CODEX_SESSIONS_DIR'] = join(root, 'codex')
process.env['BLACKBOX_SNAPSHOT_CACHE'] = join(root, 'snapshots')
process.env['BLACKBOX_EVENT_CACHE'] = join(root, 'event-cache')
after(() => rmSync(root, { recursive: true, force: true }))

// Hand-authored source sequence and API sequence intentionally differ.
const source = (seq: number, type: string) => ({ runtime: 'dsh', type, seq, turn: 1, step: 2 })
function rows(id = 'retry-one', session = 'parent'): Event[] {
  return [
    { v: 1, run: 'run', session, agent: 'lead', seq: 0, t: 0, kind: 'run.start', data: {} },
    { v: 1, run: 'run', session, agent: 'lead', seq: 1, t: 100, kind: 'llm.retry' as Event['kind'], data: {
      phase: 'scheduled', retryId: id, retry: 1, maxRetries: 3, provider: 'synthetic', delayMs: 100,
      failure: { code: 'SYNTHETIC_429', message: '<b>synthetic failure</b>', status: 429 }, source: source(10, 'llm/retry'),
    } },
    { v: 1, run: 'run', session, agent: 'lead', seq: 2, t: 200, kind: 'llm.retry' as Event['kind'], data: {
      phase: 'started', retryId: id, retry: 1, source: source(11, 'llm/retry-started'),
    } },
    { v: 1, run: 'run', session, agent: 'lead', seq: 3, t: 300, kind: 'llm.activity' as Event['kind'], data: {
      activity: 'message', source: source(12, 'assistant/message'),
    } },
  ]
}
const encode = (events: Event[]) => events.map((e) => JSON.stringify(e)).join('\n') + '\n'

type SourceFactory = (file: string, follow: boolean) => EventSource & { error?: string }

async function serve(
  file: string,
  run: (get: (path: string) => Promise<Response>) => Promise<void>,
  follow = false,
  sourceFactory?: SourceFactory,
) {
  const router = createRouter({ file, follow }, sourceFactory)
  const server = createServer(router.handle)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  try {
    await run((path) => fetch(`http://127.0.0.1:${address.port}${path}`, { signal: AbortSignal.timeout(10_000) }))
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

test('重试 HTTP：分阶段回放、原生序号与限制均不泄漏未来', async () => {
  const file = join(root, 'retry.ndjson')
  writeFileSync(file, encode(rows()))
  await serve(file, async (get) => {
    const response = await get('/api/retries?at=99')
    assert.equal(response.status, 200)
    assert.equal((await response.json()).total, 0)
    const scheduled = await (await get('/api/retries?at=100')).json()
    assert.equal(scheduled.total, 1)
    assert.equal(scheduled.records[0].status, 'scheduled')
    assert.equal(scheduled.records[0].scheduled.seq, 1)
    assert.equal(scheduled.records[0].scheduled.sourceSeq, 10)
    assert.equal(scheduled.records[0].started, undefined)
    assert.equal(scheduled.records[0].activity, undefined)
    const started = await (await get('/api/retries?at=200')).json()
    assert.equal(started.records[0].status, 'started')
    assert.equal(started.records[0].activity, undefined)
    const result = await (await get('/api/retries?limit=1')).json()
    assert.equal(result.coverage, 'full')
    assert.equal(result.loading, false)
    assert.match(result.notice, /当前|记录/)
    assert.equal(result.records[0].status, 'activity_observed')
    assert.equal(result.records[0].failure.status, 429)
    assert.equal(result.records[0].activity.sourceSeq, 12)
    assert.equal(result.records[0].activity.activity, 'message')
    assert.equal((await (await get('/api/retries?session=other')).json()).total, 0)
    assert.equal((await (await get('/api/retries?session=parent')).json()).total, 1)
  })
})

test('重试 HTTP：file 切换只返回目标会话，实时追加可观察阶段变化', async () => {
  const file = join(root, 'following.ndjson')
  const otherDir = process.env['DSH_SESSIONS_DIR']!
  mkdirSync(otherDir, { recursive: true })
  const other = join(otherDir, 'other.ndjson')
  writeFileSync(file, encode(rows().slice(0, 2)))
  writeFileSync(other, encode(rows('retry-other', 'child')))
  await serve(file, async (get) => {
    assert.equal((await (await get('/api/retries')).json()).records[0].status, 'scheduled')
    appendFileSync(file, encode(rows().slice(2)))
    const appended = await (await get('/api/retries')).json()
    assert.equal(appended.records[0].status, 'activity_observed')
    const selected = await (await get(`/api/retries?file=${encodeURIComponent(other)}`)).json()
    assert.equal(selected.total, 1)
    assert.equal(selected.records[0].retryId, 'retry-other')
    assert.equal(selected.records[0].session, 'child')
    assert.equal((await (await get('/api/retries?at=100')).json()).records[0].status, 'scheduled')
  }, true)
})

test('重试 HTTP：尾部索引会明确标记 partial coverage', async () => {
  const file = join(root, 'partial.ndjson')
  const events = rows()
  writeFileSync(file, encode(events))
  const partialSource: EventSource = {
    file,
    follow: false,
    native: true,
    partial: true,
    loading: false,
    diagnostics: createDiagnostics(false),
    reload: () => buildIndex(events, { file }),
  }
  await serve(file, async (get) => {
    const response = await get('/api/retries')
    assert.equal(response.status, 200)
    const result = await response.json()
    assert.equal(result.coverage, 'tail')
    assert.equal(result.loading, false)
    assert.match(result.notice, /尾部/)
    assert.equal(result.records[0].status, 'activity_observed')
  }, false, () => partialSource)
})

test('重试 HTTP：无效时间或 limit 返回 400，无重试日志明确返回空集合', async () => {
  const file = join(root, 'empty.ndjson')
  writeFileSync(file, encode(rows().slice(0, 1)))
  await serve(file, async (get) => {
    for (const query of ['at=-1', 'at=NaN', 'at=Infinity', 'at=', 'at=%20', 'at=0x10', 'limit=0', 'limit=501', 'limit=1.5', 'limit=', 'limit=1e2', 'limit=NaN']) {
      assert.equal((await get(`/api/retries?${query}`)).status, 400, query)
    }
    for (const query of ['at=.5', 'at=1.', 'at=1e2']) {
      assert.equal((await get(`/api/retries?${query}`)).status, 200, query)
    }
    const empty = await (await get('/api/retries')).json()
    assert.equal(empty.total, 0)
    assert.deepEqual(empty.records, [])
    assert.equal(empty.coverage, 'full')
  })
})

test('重试 HTTP：DSH 原生 worker 冷启动等待真实索引，不把未加载当无重试', async () => {
  const file = join(root, 'native-session.jsonl.zstd')
  const base = 1_000_000
  const lines = [
    { type: 'session', version: 4, id: 'native', createdAt: base },
    { type: 'llm/retry', seq: 10, time: base + 100, data: { retryId: 'native-retry', turn: 1, step: 2, retry: 1, delayMs: 100 } },
    { type: 'llm/retry-started', seq: 11, time: base + 200, data: { retryId: 'native-retry', turn: 1, step: 2, retry: 1 } },
    { type: 'assistant/attempt', seq: 12, time: base + 300, data: { turn: 1, step: 2, stream: [] } },
  ]
  writeFileSync(file, zstdCompressSync(Buffer.from(lines.map((row) => JSON.stringify(row)).join('\n') + '\n')))
  await serve(file, async (get) => {
    const response = await get('/api/retries')
    assert.equal(response.status, 200)
    const result = await response.json()
    assert.equal(result.total, 1)
    assert.equal(result.loading, false)
    assert.equal(result.records[0].activity.activity, 'attempt')
    assert.equal(result.records[0].activity.sourceSeq, 12)
  })
})

test('重试 HTTP：原生会话异步解码失败返回错误，不伪装成没有重试', async () => {
  const file = join(root, 'failed-session.zstd')
  writeFileSync(file, 'synthetic source')
  const failedSource: EventSource & { error?: string } = {
    file,
    follow: false,
    native: true,
    partial: false,
    loading: true,
    diagnostics: createDiagnostics(false),
    error: 'synthetic decode failure',
    whenReady: async () => {},
    reload: () => buildIndex([], { file }),
  }
  await serve(file, async (get) => {
    const response = await get('/api/retries')
    assert.equal(response.status, 500)
    assert.deepEqual(await response.json(), { error: 'failed to load retries' })
  }, false, () => failedSource)
})
