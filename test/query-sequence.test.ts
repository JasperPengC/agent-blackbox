import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openSessionSource } from '../src/session-source.ts'
import { createRouter } from '../src/server.ts'
import type { Event } from '../src/schema.ts'

const row = (seq: number, kind: Event['kind'], message: string): Event =>
  ({ v: 1, seq, t: 1000, run: 'r', session: 's', agent: 'a', kind, data: { message } })
const encode = (events: Event[]) => events.map((event) => JSON.stringify(event)).join('\n') + '\n'

test('查询 seq：极大、倒退和稀疏源序号不消耗安全 ordinal，冷读与追加一致', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bb-query-seq-'))
  const file = join(dir, 'synthetic.ndjson')
  const events = [
    row(Number.MAX_SAFE_INTEGER, 'error', 'first'), row(0, 'checkpoint', 'middle'),
    row(1, 'error', 'second'), row(2, 'error', 'third'), row(Number.MAX_VALUE, 'checkpoint', 'large'),
  ]
  writeFileSync(file, encode(events.slice(0, 1)))
  try {
    const source = openSessionSource(file, true)
    assert.deepEqual(source.reload().events.map((event) => event.seq), [0])
    appendFileSync(file, encode(events.slice(1, 3)))
    assert.deepEqual(source.reload().events.map((event) => event.seq), [0, 1, 2])
    appendFileSync(file, encode(events.slice(3)))
    const live = source.reload()
    assert.deepEqual(live.events.map((event) => event.seq), [0, 1, 2, 3, 4])
    assert.equal(new Set(live.events.map((event) => event.seq)).size, 5)
    assert.ok(live.events.every((event) => Number.isSafeInteger(event.seq)))
    assert.deepEqual(live.events.map((event) => event.sourceSeq), [Number.MAX_SAFE_INTEGER, 0, 1, 2, Number.MAX_VALUE])
    const cold = openSessionSource(file, false).reload()
    assert.deepEqual(cold.events, live.events)
    assert.deepEqual(cold.failures.map((event) => event.seq), [0, 2, 3])
    assert.equal(source.reload().events.length, 5, '重复 poll 不重复接纳')
    assert.equal(readFileSync(file, 'utf8'), encode(events), '源文件保持原序号和内容')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('查询 seq：丢弃行、空行和未完成半行不占 ordinal，降级无源序号仍保留 null', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bb-query-salvage-'))
  const file = join(dir, 'synthetic.ndjson')
  writeFileSync(file, 'invalid JSON\n\n' + JSON.stringify({ v: 1, t: 1000, run: 'r', session: 's', agent: 'a', kind: 'future', data: {} }) + '\n')
  try {
    const source = openSessionSource(file, true)
    const first = source.reload()
    assert.deepEqual(first.events.map((event) => [event.seq, event.sourceSeq]), [[0, null]])
    appendFileSync(file, JSON.stringify(row(Number.MAX_SAFE_INTEGER, 'error', 'complete')))
    assert.equal(source.reload().events.length, 1)
    appendFileSync(file, '\n')
    const second = source.reload()
    assert.deepEqual(second.events.map((event) => [event.seq, event.sourceSeq]), [[0, null], [1, Number.MAX_SAFE_INTEGER]])
    assert.equal(source.diagnostics.skippedLines, 1)
    assert.equal(source.diagnostics.salvagedLines, 1)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('HTTP 查询 seq：极大源 seq 后的 first/next/previous 都可用，合法追加不丢失', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bb-query-http-'))
  const file = join(dir, 'synthetic.ndjson')
  writeFileSync(file, encode([row(Number.MAX_SAFE_INTEGER, 'error', 'first')]))
  const router = createRouter({ file, follow: true })
  const server = createServer(router.handle)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  const get = async (path: string) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, { signal: AbortSignal.timeout(3000) })
    assert.equal(response.status, 200, path)
    return response.json()
  }
  try {
    const first = await get('/api/failures?direction=first')
    assert.equal(first.event.seq, 0)
    assert.equal(first.event.sourceSeq, Number.MAX_SAFE_INTEGER)
    appendFileSync(file, encode([row(0, 'checkpoint', 'middle'), row(1, 'error', 'second')]))
    const next = await get(`/api/failures?direction=next&seq=${first.event.seq}`)
    assert.equal(next.event.seq, 2)
    assert.equal(next.event.sourceSeq, 1)
    appendFileSync(file, encode([row(2, 'error', 'third')]))
    const last = await get(`/api/failures?direction=next&seq=${next.event.seq}`)
    assert.equal(last.event.seq, 3)
    assert.equal(last.count, 3)
    assert.equal((await get(`/api/failures?direction=previous&seq=${last.event.seq}`)).event.seq, 2)
    assert.equal((await get(`/api/failures?direction=previous&seq=${next.event.seq}`)).event.seq, 0)
    assert.equal((await get(`/api/failures?direction=next&seq=${last.event.seq}`)).event, null)
    const state = (await get('/api/state')).state
    assert.equal(state.seq, 3)
    assert.equal(state.stats.events, 4)
    assert.equal(state.stats.errors, 3)
    assert.deepEqual((await get('/api/events')).events.map((event: Event) => event.seq), [0, 1, 2, 3])
    assert.deepEqual(openSessionSource(file, false).reload().events, router.reload().events)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(dir, { recursive: true, force: true })
  }
})

test('HTTP events seq 深链：同一时间戳仍按精确 seq 返回单条事件并严格拒绝非法序号', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bb-event-seq-'))
  const file = join(dir, 'synthetic.ndjson')
  writeFileSync(file, encode([
    { ...row(0, 'error', 'first at same time'), t: 1000 },
    { ...row(1, 'checkpoint', 'second at same time'), t: 1000 },
  ]))
  const router = createRouter({ file, follow: false })
  const server = createServer(router.handle)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  const get = (path: string) => fetch(`http://127.0.0.1:${address.port}${path}`, { signal: AbortSignal.timeout(3000) })
  try {
    for (const [seq, expectedMessage] of [[0, 'first at same time'], [1, 'second at same time']] as const) {
      const response = await get(`/api/events?seq=${seq}`)
      assert.equal(response.status, 200)
      const result = await response.json()
      assert.equal(result.event.seq, seq)
      assert.equal(result.event.t, 1000)
      assert.equal(result.event.data.message, expectedMessage)
      assert.equal('events' in result, false, 'seq mode returns one exact event')
    }
    for (const query of [
      'seq=', 'seq=%20', 'seq=-1', 'seq=1.0', 'seq=1e0', 'seq=00',
      'seq=9007199254740992', 'seq=1&seq=2', 'seq=1&from=0', 'seq=1&limit=1',
    ]) {
      assert.equal((await get(`/api/events?${query}`)).status, 400, query)
    }
    assert.equal((await get('/api/events?seq=2')).status, 404, '未知序号不是空事件列表')
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(dir, { recursive: true, force: true })
  }
})
