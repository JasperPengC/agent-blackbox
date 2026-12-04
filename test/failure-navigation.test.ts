import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync, zstdCompressSync } from 'node:zlib'
import { buildIndex, extendIndex } from '../src/projector.ts'
import { startServer, type BlackboxServer } from '../src/server.ts'
import { DEFAULT_SNAPSHOT_QUERY, readSnapshot, writeSnapshot } from '../src/snapshot-cache.ts'
import type { Event } from '../src/schema.ts'
import type { SourceSession } from '../src/sources.ts'

const root = mkdtempSync(join(tmpdir(), 'bb-failures-'))
process.env['BLACKBOX_NO_WORKER'] = '1'
process.env['DSH_SESSIONS_DIR'] = join(root, 'dsh')
process.env['CLAUDE_PROJECTS_DIR'] = join(root, 'claude')
process.env['CODEX_SESSIONS_DIR'] = join(root, 'codex')
process.env['BLACKBOX_SNAPSHOT_CACHE'] = join(root, 'snapshots')
process.env['BLACKBOX_EVENT_CACHE'] = join(root, 'events')
after(() => rmSync(root, { recursive: true, force: true }))

const event = (seq: number, kind: Event['kind'], data: Event['data'] = {}, t = 1000): Event =>
  ({ v: 1, seq, t, run: 'r', session: 's', agent: 'a', kind, data })
const events = () => [
  event(0, 'run.start', {}, 0),
  event(1, 'tool.result', {}),
  event(2, 'tool.result', { ok: true, content: 'ordinary error wording' }),
  event(3, 'tool.result', { ok: false, content: '<script>synthetic</script>' }),
  event(4, 'error', { message: 'explicit synthetic failure' }),
  event(5, 'tool.result', { ok: 'false' }),
]

async function withServer(rows: Event[], run: (server: BlackboxServer, file: string) => Promise<void>) {
  const dir = mkdtempSync(join(root, 'session-'))
  const file = join(dir, 'synthetic.ndjson')
  writeFileSync(file, rows.map((e) => JSON.stringify(e)).join('\n') + '\n')
  const server = await startServer({ file, port: 20000 + Math.floor(Math.random() * 30000), follow: true })
  try { await run(server, file) } finally { await server.close() }
}

const get = (server: BlackboxServer, path: string) => fetch(`${server.url}${path}`, { signal: AbortSignal.timeout(3000) })

test('失败索引：只收明确失败，增量追加与冷读一致且不重复', () => {
  const ix = buildIndex(events())
  assert.deepEqual(ix.failures?.map((e) => e.seq), [3, 4])
  const incoming = [event(6, 'tool.result', {}), event(7, 'tool.result', { ok: false }, 500)]
  extendIndex(ix, incoming)
  extendIndex(ix, incoming)
  assert.deepEqual(ix.failures.map((e) => [e.seq, e.t]), [[3, 1000], [4, 1000], [7, 1000]])
  assert.deepEqual(ix.failures, buildIndex([...events(), ...incoming]).failures)
})

test('HTTP 失败导航：同时间戳按 seq 前后定位，边界不循环', async () => {
  await withServer(events(), async (server) => {
    const cases: Array<[string, number | null, number | null]> = [
      ['', 3, 0], ['?direction=first', 3, 0], ['?direction=next&seq=3', 4, 1],
      ['?direction=previous&seq=4', 3, 0], ['?direction=next&seq=4', null, null],
      ['?direction=previous&seq=3', null, null], ['?direction=next&seq=2', 3, 0],
      ['?direction=previous&seq=5', 4, 1], ['?direction=first&seq=5', 3, 0],
    ]
    for (const [query, seq, index] of cases) {
      const response = await get(server, `/api/failures${query}`)
      assert.equal(response.status, 200, query)
      const result = await response.json()
      assert.equal(result.count, 2, query)
      assert.equal(result.index, index, query)
      assert.equal(result.event?.seq ?? null, seq, query)
      if (seq === null) assert.equal(result.event, null)
    }
    assert.equal((await (await get(server, '/api/meta')).json()).failureCount, 2)
    assert.deepEqual((await (await get(server, '/api/state?t=0')).json()).failurePosition, { previous: false, next: true })
    assert.deepEqual((await (await get(server, '/api/state?t=1000')).json()).failurePosition, { previous: true, next: false })
  })
})

test('HTTP 失败导航：空集合与实时追加返回当前 seq 和完整 payload', async () => {
  await withServer([event(0, 'tool.result', { content: 'error in ordinary text' }, 0)], async (server, file) => {
    assert.deepEqual(await (await get(server, '/api/failures?direction=first')).json(), { count: 0, index: null, event: null })
    appendFileSync(file, JSON.stringify(event(0, 'tool.result', {})) + '\n')
    appendFileSync(file, JSON.stringify(event(0, 'error', { message: 'appended synthetic failure' })) + '\n')
    const response = await get(server, '/api/failures?direction=next&seq=0')
    assert.equal(response.status, 200)
    const result = await response.json()
    assert.equal(result.count, 1)
    assert.equal(result.event.seq, 2, '使用重编号后的 API seq')
    assert.equal(result.event.sourceSeq, 0)
    assert.equal(result.event.data.message, 'appended synthetic failure')
    assert.equal((await (await get(server, '/api/meta')).json()).failureCount, 1)
    assert.equal((await (await get(server, '/api/live')).json()).failureCount, 1)
    assert.deepEqual(server.index().failures.map((e) => e.seq), [2])
  })
})

test('HTTP 失败导航：非法方向、非法 seq 与缺失前后游标返回 400', async () => {
  await withServer(events(), async (server) => {
    for (const query of [
      'direction=last', 'direction=', 'direction=next', 'direction=previous',
      'seq=-1', 'seq=1.5', 'seq=NaN', 'seq=Infinity', 'seq=', 'seq=%20',
      'seq=0x3', 'seq=1e3', 'seq=9007199254740992',
    ]) {
      assert.equal((await get(server, `/api/failures?${query}`)).status, 400, query)
    }
  })
})

test('失败计数快照：旧 v4 元数据失效，新快照携带 failureCount', () => {
  const session: SourceSession = {
    runtime: 'codex', adapter: 'codex-session', sessionId: 'synthetic', project: 'synthetic',
    file: join(root, 'synthetic.jsonl'), format: 'jsonl', size: 1, mtime: Date.now() - 300_000,
  }
  const opts = { full: false, tailBytes: 8 * 1024 * 1024 }
  const snapshot = {
    v: 4, duration: 1000, query: DEFAULT_SNAPSHOT_QUERY, meta: { failureCount: 2 },
    series: { buckets: [] }, state: { state: {}, attribution: {} },
    spans: { from: 0, to: 1000, count: 0, spans: [] }, events: { from: 0, to: 1000, count: 0, events: [] },
  }
  assert.equal(writeSnapshot(session, opts, snapshot), true)
  assert.equal(readSnapshot(session, opts)?.meta['failureCount'], 2)
  const file = join(process.env['BLACKBOX_SNAPSHOT_CACHE']!, readdirSync(process.env['BLACKBOX_SNAPSHOT_CACHE']!)[0]!)
  writeFileSync(file, gzipSync(JSON.stringify({ ...snapshot, meta: {} })))
  assert.equal(readSnapshot(session, opts), undefined, '旧快照不能假称失败计数为零')
})

test('HTTP 原生冷启动：首次失败请求等待索引，实时重建后前后结果一致', async () => {
  const file = join(root, 'native-synthetic.jsonl.zstd')
  const frame = (row: unknown) => zstdCompressSync(Buffer.from(JSON.stringify(row) + '\n'))
  writeFileSync(file, Buffer.concat([
    frame({ type: 'session', version: 4, id: 'native-synthetic', createdAt: 1_000_000 }),
    frame({ type: 'tool/call', time: 1_001_000, data: { callId: 'first', name: 'bash' } }),
    frame({ type: 'tool/result', time: 1_001_001, data: { message: { toolCallId: 'first', isError: true, content: 'first synthetic error' } } }),
  ]))
  const server = await startServer({ file, port: 20000 + Math.floor(Math.random() * 30000), follow: true })
  try {
    const first = await (await get(server, '/api/failures')).json()
    assert.equal(first.count, 1, '冷启动不能把尚未建好的索引显示为空集合')
    assert.equal(first.event.data.output, 'first synthetic error')
    appendFileSync(file, Buffer.concat([
      frame({ type: 'tool/call', time: 1_002_000, data: { callId: 'second', name: 'bash' } }),
      frame({ type: 'tool/result', time: 1_002_001, data: { message: { toolCallId: 'second', isError: true, content: 'second synthetic error' } } }),
    ]))
    const next = await (await get(server, `/api/failures?direction=next&seq=${first.event.seq}`)).json()
    assert.equal(next.count, 2)
    assert.equal(next.event.data.output, 'second synthetic error')
    const previous = await (await get(server, `/api/failures?direction=previous&seq=${next.event.seq}`)).json()
    assert.equal(previous.event.seq, first.event.seq)
  } finally { await server.close() }
})
