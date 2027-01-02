import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { emitRaw } from '../src/adapters/types.ts'
import { createDiagnostics } from '../src/diagnostics.ts'
import { NdjsonTail } from '../src/ndjson.ts'
import { buildIndex } from '../src/projector.ts'
import { createRouter } from '../src/server.ts'
import { FULL_LOAD_LIMIT, getSessionEvents, openSessionSource, type EventSource } from '../src/session-source.ts'
import { buildInWorker } from '../src/session-worker-client.ts'
import type { Draft, Event } from '../src/schema.ts'
import type { SourceSession } from '../src/sources.ts'

const root = mkdtempSync(join(tmpdir(), 'bb-diagnostics-'))
process.env['DSH_SESSIONS_DIR'] = join(root, 'dsh')
process.env['CLAUDE_PROJECTS_DIR'] = join(root, 'claude')
process.env['CODEX_SESSIONS_DIR'] = join(root, 'codex')
process.env['BLACKBOX_EVENT_CACHE'] = join(root, 'events')
process.env['BLACKBOX_SNAPSHOT_CACHE'] = join(root, 'snapshots')
after(() => rmSync(root, { recursive: true, force: true }))

function row(seq = 0, kind: string = 'checkpoint', data: Event['data'] = {}): string {
  return JSON.stringify({ v: 1, seq, t: seq, run: 'r', session: 's', agent: 'a', kind, data })
}

const empty = { skippedLines: 0, salvagedLines: 0, rawEvents: 0, truncatedEvents: 0, issues: [] }

for (const [name, initialSeq, degraded, finalSeq] of [
  ['无 seq 降级后保留下一条正常序列', 0, '{"v":1}', 1],
  ['较小 seq 的未知类型实际保留', 3, row(1, 'future'), 4],
] as const) {
  test(`NDJSON source：${name}，诊断与可查看事件一致`, () => {
    const dir = mkdtempSync(join(root, 'seq-source-'))
    const file = join(dir, 'run.ndjson')
    writeFileSync(file, row(initialSeq) + '\n')
    const source = openSessionSource(file, true)
    try {
      const first = source.reload().events[0]!
      assert.equal(first.seq, 0)
      assert.equal(first.sourceSeq ?? first.seq, initialSeq)
      appendFileSync(file, degraded + '\n')
      const afterRaw = source.reload()
      assert.equal(afterRaw.events.filter((event) => event.kind === 'raw').length, 1)
      assert.equal(source.diagnostics.salvagedLines, 1)
      assert.equal(source.diagnostics.rawEvents, 1)
      appendFileSync(file, row(finalSeq, 'checkpoint', { name: 'must-survive' }) + '\n')
      const completed = source.reload()
      assert.equal(completed.events.length, 3)
      assert.equal(completed.events.at(-1)?.data['name'], 'must-survive')
      assert.equal(completed.events.at(-1)?.sourceSeq, finalSeq)
      assert.deepEqual(completed.events.map((event) => event.seq), [0, 1, 2])
      const reopened = openSessionSource(file, false)
      assert.deepEqual(reopened.reload().events, completed.events)
      assert.deepEqual(reopened.diagnostics, source.diagnostics)
      const diagnostics = structuredClone(source.diagnostics)
      source.reload()
      assert.deepEqual(source.diagnostics, diagnostics)
      assert.equal(source.diagnostics.skippedLines, 0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test(`HTTP：${name}，正常事件与 raw 均可查看`, async () => {
    const file = join(process.env['CODEX_SESSIONS_DIR']!, `${initialSeq}-seq-api.ndjson`)
    mkdirSync(process.env['CODEX_SESSIONS_DIR']!, { recursive: true })
    writeFileSync(file, row(initialSeq) + '\n')
    await withApi(file, async (get) => {
      assert.equal((await get('/api/meta')).eventCount, 1)
      appendFileSync(file, degraded + '\n')
      const afterRaw = await get('/api/events')
      assert.equal(afterRaw.events.filter((event: Event) => event.kind === 'raw').length, 1)
      const meta = await get('/api/meta')
      assert.equal(meta.diagnostics.rawEvents, 1)
      assert.equal(meta.diagnostics.salvagedLines, 1)
      appendFileSync(file, row(finalSeq, 'checkpoint', { name: 'must-survive' }) + '\n')
      const completed = await get('/api/events')
      assert.equal(completed.events.length, 3)
      assert.equal(completed.events.at(-1).data.name, 'must-survive')
      assert.equal(completed.events.at(-1).sourceSeq, finalSeq)
      assert.deepEqual(completed.events.map((event: Event) => event.seq), [0, 1, 2])
      const repeated = await get('/api/meta')
      assert.equal(repeated.eventCount, 3)
      assert.deepEqual(repeated.diagnostics, meta.diagnostics)
    })
  })
}

test('NDJSON 诊断累计全文件行号，重复 reload 与未完成半行不重复计量', () => {
  const dir = mkdtempSync(join(root, 'tail-'))
  const file = join(dir, 'run.ndjson')
  writeFileSync(file, row() + '\n\nnot json\n' + row(1, 'future') + '\n{"v":')
  const source = openSessionSource(file, true)
  try {
    assert.equal(source.reload().events.length, 2)
    assert.ok(source.diagnostics, '数据源应交付解析诊断')
    assert.equal(source.diagnostics.skippedLines, 1)
    assert.equal(source.diagnostics.salvagedLines, 1)
    assert.equal(source.diagnostics.rawEvents, 1)
    assert.deepEqual(source.diagnostics.issues.map((issue) => issue.line), [3, 4])
    const before = structuredClone(source.diagnostics)
    source.reload()
    assert.deepEqual(source.diagnostics, before)
    appendFileSync(file, '1}\n')
    const completed = source.reload()
    assert.equal(completed.events.length, 3)
    assert.equal(completed.events.at(-1)?.kind, 'raw')
    assert.equal(completed.events.at(-1)?.data['line'], '{"v":1}')
    assert.equal(source.diagnostics.salvagedLines, 2)
    assert.deepEqual(source.diagnostics.issues.map((issue) => issue.line), [3, 4, 5])
    appendFileSync(file, 'invalid\n'.repeat(25))
    source.reload()
    assert.equal(source.diagnostics.skippedLines, 26)
    assert.equal(source.diagnostics.issues.length, 20)
    assert.equal(source.diagnostics.issues.at(-1)?.line, 22)
    const tail = new NdjsonTail(file)
    tail.prime()
    appendFileSync(file, 'broken\n')
    assert.deepEqual(tail.poll().issues.map((issue) => issue.line), [31])
    assert.equal(tail.poll().skipped, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('raw 截断明确记录原长度，只截断展示内容', () => {
  const emitted: Draft[] = []
  emitRaw((draft) => emitted.push(draft), 'x'.repeat(4001))
  emitRaw((draft) => emitted.push(draft), 'x'.repeat(4000))
  assert.equal(emitted[0]?.data?.['truncated'], true)
  assert.equal(emitted[0]?.data?.['originalLength'], 4001)
  assert.equal(String(emitted[0]?.data?.['line']).length, 4000)
  assert.equal(emitted[1]?.data?.['truncated'], undefined)
})

async function withApi(
  file: string,
  run: (get: (path: string) => Promise<any>) => Promise<void>,
  sourceFactory: typeof openSessionSource = openSessionSource,
): Promise<void> {
  const router = createRouter({ file, follow: true }, sourceFactory)
  const server = createServer(router.handle)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  const get = async (path: string) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, { signal: AbortSignal.timeout(5000) })
    const body = await response.json()
    assert.equal(response.status, 200, JSON.stringify(body))
    return body
  }
  try {
    await run(get)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

test('HTTP metadata 交付诊断，坏行实时追加可观察且切换会话清空旧问题', async () => {
  const file = join(process.env['CODEX_SESSIONS_DIR']!, 'api.ndjson')
  const clean = join(process.env['CODEX_SESSIONS_DIR']!, 'clean.ndjson')
  mkdirSync(process.env['CODEX_SESSIONS_DIR']!, { recursive: true })
  writeFileSync(file, row() + '\nnot json\n' + row(1, 'future') + '\n')
  writeFileSync(clean, row() + '\n')
  await withApi(file, async (get) => {
    const first = await get('/api/meta')
    assert.equal(first.coverage, 'full')
    assert.equal(first.partial, false)
    assert.equal(first.diagnostics.skippedLines, 1)
    assert.equal(first.diagnostics.salvagedLines, 1)
    assert.equal(first.eventCount, 2)
    appendFileSync(file, '{"v":')
    assert.equal((await get('/api/meta')).diagnostics.salvagedLines, 1)
    appendFileSync(file, '1}\n')
    const completed = await get('/api/events')
    assert.equal(completed.events.filter((event: Event) => event.kind === 'raw').length, 2)
    assert.equal(completed.events.at(-1).data.line, '{"v":1}')
    appendFileSync(file, 'not json\n')
    const live = await get('/api/live')
    assert.equal(live.eventCount, 3)
    assert.equal(live.diagnostics.skippedLines, 2)
    assert.equal((await get('/api/meta')).diagnostics.skippedLines, 2)
    const switched = await get(`/api/meta?file=${encodeURIComponent(clean)}`)
    assert.deepEqual(switched.diagnostics, empty)
    assert.equal((await get('/api/meta')).diagnostics.skippedLines, 2)
  })
})

function nativeFile(name: string, padding = 0): SourceSession {
  const file = join(process.env['CODEX_SESSIONS_DIR']!, '2026', '12', '05', `rollout-${name}.jsonl`)
  mkdirSync(join(process.env['CODEX_SESSIONS_DIR']!, '2026', '12', '05'), { recursive: true })
  const first = JSON.stringify({ type: 'session_meta', timestamp: '2026-12-05T00:00:00Z', payload: { session_id: name, cwd: '/synthetic' } }) + '\n'
  writeFileSync(file, first)
  if (padding) appendFileSync(file, Buffer.alloc(padding, 0x20))
  appendFileSync(file, 'x'.repeat(4001) + '\n')
  const old = new Date(Date.now() - 300_000)
  utimesSync(file, old, old)
  const stat = statSync(file)
  return { runtime: 'codex', adapter: 'codex-session', sessionId: name, project: 'synthetic', file, format: 'jsonl', size: stat.size, mtime: stat.mtimeMs }
}

test('原生解码、worker、磁盘缓存及首屏快照保留相同诊断与未知行计量', async () => {
  const session = nativeFile('diagnostics')
  const original = readFileSync(session.file, 'utf8')
  const first = getSessionEvents(session)
  const want = { skippedLines: null, salvagedLines: null, rawEvents: 1, truncatedEvents: 1, issues: [] }
  assert.equal(first.cached, false)
  assert.deepEqual(first.diagnostics, want)
  const second = getSessionEvents(session)
  assert.equal(second.cached, true)
  assert.deepEqual(second.diagnostics, want)
  await withApi(session.file, async (get) => {
    delete process.env['BLACKBOX_NO_WORKER']
    const decoded = await buildInWorker(session, false)
    assert.equal(decoded.cached, true)
    assert.deepEqual(decoded.diagnostics, want)
    const meta = await get('/api/meta')
    assert.deepEqual(meta.diagnostics, want)
    assert.equal(meta.coverage, 'full')
  })
  await withApi(session.file, async (get) => {
    const meta = await get('/api/meta')
    assert.equal(meta.snapshot, true)
    assert.equal(meta.loading, true)
    assert.deepEqual(meta.diagnostics, want)
    assert.equal(meta.coverage, 'full')
  })
  assert.equal(readFileSync(session.file, 'utf8'), original)
})

test('原生大会话范围按尾部/全部返回，full 不推测未计量行数', async () => {
  const session = nativeFile('coverage', FULL_LOAD_LIMIT + 1)
  await withApi(session.file, async (get) => {
    const tail = await get('/api/meta')
    assert.equal(tail.partial, true)
    assert.equal(tail.coverage, 'tail')
    assert.equal(tail.diagnostics.rawEvents, 1)
    const full = await get('/api/meta?full=1')
    assert.equal(full.partial, false)
    assert.equal(full.coverage, 'full')
    assert.equal(full.diagnostics.skippedLines, null)
    assert.equal(full.diagnostics.salvagedLines, null)
    assert.equal(full.diagnostics.truncatedEvents, 1)
  })
})

test('会话解码错误通过 metadata 返回具体错误，不伪装成持续加载', async () => {
  const apiSession = nativeFile('metadata-error')
  let loading = true
  let sourceError: string | undefined
  let retries = 0
  const readyAfterFailure = new Promise<void>((resolve) => {
    setTimeout(() => {
      loading = false
      sourceError = '模拟会话解码失败'
      resolve()
    }, 0)
  })
  const failedSource: EventSource = {
    file: apiSession.file,
    follow: false,
    native: true,
    partial: false,
    get loading() { return loading },
    get error() { return sourceError },
    diagnostics: createDiagnostics(false),
    whenReady: () => readyAfterFailure,
    reload: () => buildIndex([], { file: apiSession.file }),
    retry: () => {
      retries++
      loading = false
      sourceError = undefined
    },
  }
  await withApi(apiSession.file, async (get) => {
    const meta = await get('/api/meta')
    assert.equal(meta.loading, false)
    assert.equal(meta.error, '模拟会话解码失败')
    const retried = await get('/api/meta?retry=1')
    assert.equal(retries, 1)
    assert.equal(retried.loading, false)
    assert.equal(retried.error, undefined)
  }, () => failedSource)
})

test('原生 HTTP 实时追加后的 raw 诊断与可查看事件一致', async () => {
  const session = nativeFile('api-live')
  await withApi(session.file, async (get) => {
    assert.equal((await get('/api/meta')).diagnostics.rawEvents, 1)
    appendFileSync(session.file, 'new raw\n')
    const meta = await get('/api/meta')
    assert.equal(meta.diagnostics.rawEvents, 2)
    const events = await get('/api/events')
    assert.equal(events.events.filter((event: Event) => event.kind === 'raw').length, 2)
    assert.equal(events.events.filter((event: Event) => event.data['line'] === 'new raw').length, 1)
    assert.equal((await get('/api/meta')).diagnostics.rawEvents, 2)
  })
})
