import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRouter } from '../src/server.ts'
import { buildIndex, seek } from '../src/projector.ts'
import { DEFAULT_SNAPSHOT_QUERY, readSnapshot, writeSnapshot } from '../src/snapshot-cache.ts'
import type { Event } from '../src/schema.ts'
import type { SourceSession } from '../src/sources.ts'

function eventsWithPending(): Event[] {
  const rows: Array<{ kind: Event['kind']; call: string; data: Event['data'] }> = [
    { kind: 'tool.call', call: 'old-pending', data: { tool: 'shell' } },
  ]
  for (let i = 0; i < 2500; i++) rows.push(
    { kind: 'tool.call', call: `c${i}`, data: { tool: 'shell' } },
    { kind: 'tool.result', call: `c${i}`, data: { ok: true } },
  )
  return rows.map((row, seq) => ({ v: 1, seq, t: seq, run: 'r', session: 's', agent: 'a', ...row }))
}

test('HTTP state: 展示跨度截断后等待仍为 1，实时返回后为 0，倒带恢复 1', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bb-pending-api-'))
  const file = join(dir, 'pending.ndjson')
  const events = eventsWithPending()
  writeFileSync(file, events.map((e) => JSON.stringify(e)).join('\n') + '\n')
  const router = createRouter({ file, follow: true })
  const server = createServer(router.handle)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  const get = async (path: string) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, { signal: AbortSignal.timeout(2000) })
    assert.equal(response.status, 200)
    return response.json()
  }
  try {
    const display = await get('/api/spans?limit=2500')
    assert.equal(display.spans.length, 2500)
    assert.equal(display.spans.filter((span: { end: number | null }) => span.end === null).length, 0)
    assert.equal((await get('/api/state')).state.stats.toolPending, 1)
    assert.equal((await get('/api/state?t=0')).state.stats.toolPending, 1)
    const returned: Event = { v: 1, seq: events.length, t: events.length, run: 'r', session: 's', agent: 'a', kind: 'tool.result', call: 'old-pending', data: {} }
    appendFileSync(file, JSON.stringify(returned) + '\n')
    assert.equal((await get('/api/state')).state.stats.toolPending, 0)
    assert.equal((await get('/api/state?t=0')).state.stats.toolPending, 1)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(dir, { recursive: true, force: true })
  }
})

test('首屏快照: 截断为最后 2500 跨度后完整等待计数仍保留', () => {
  const root = mkdtempSync(join(tmpdir(), 'bb-pending-snapshot-'))
  const old = process.env['BLACKBOX_SNAPSHOT_CACHE']
  process.env['BLACKBOX_SNAPSHOT_CACHE'] = root
  try {
    const ix = buildIndex(eventsWithPending())
    const state = seek(ix, ix.duration)
    const display = ix.spans.slice(-DEFAULT_SNAPSHOT_QUERY.spanLimit)
    assert.equal(display.filter((span) => span.end === null).length, 0)
    const session: SourceSession = {
      runtime: 'codex', adapter: 'codex-session', sessionId: 's', project: 'synthetic', file: join(root, 'synthetic.jsonl'),
      format: 'jsonl', size: 1, mtime: Date.now() - 300_000,
    }
    const opts = { full: false, tailBytes: 8 * 1024 * 1024 }
    assert.equal(writeSnapshot(session, opts, {
      v: 2, duration: ix.duration, query: DEFAULT_SNAPSHOT_QUERY, meta: {}, series: { buckets: [] },
      state: { state, attribution: {} }, spans: { from: 0, to: ix.duration, count: display.length, spans: display },
      events: { from: 0, to: ix.duration, count: ix.events.length, events: [] },
    }), true)
    const restored = readSnapshot(session, opts)!
    assert.equal(restored.spans.spans.length, 2500)
    assert.equal((restored.state.state as typeof state).stats.toolPending, 1)
  } finally {
    if (old === undefined) delete process.env['BLACKBOX_SNAPSHOT_CACHE']
    else process.env['BLACKBOX_SNAPSHOT_CACHE'] = old
    rmSync(root, { recursive: true, force: true })
  }
})
