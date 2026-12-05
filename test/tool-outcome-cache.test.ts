import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { gzipSync } from 'node:zlib'
import { computeOverview, loadCache } from '../src/overview.ts'
import { discoverAll } from '../src/sources.ts'
import { loadPricing } from '../src/pricing.ts'
import { getSessionEvents } from '../src/session-source.ts'
import { cacheKey, readEvents } from '../src/event-cache.ts'
import { DEFAULT_SNAPSHOT_QUERY, readSnapshot, writeSnapshot } from '../src/snapshot-cache.ts'
import { buildIndex, seek } from '../src/projector.ts'
import { createDiagnostics } from '../src/diagnostics.ts'

test('三态结果: 解码缓存、总览缓存与首屏快照往返保持未知和等待', () => {
  const root = mkdtempSync(join(tmpdir(), 'bb-outcome-cache-'))
  const env: Record<string, string> = {
    DSH_SESSIONS_DIR: join(root, 'dsh'), CLAUDE_PROJECTS_DIR: join(root, 'claude'), CODEX_SESSIONS_DIR: join(root, 'codex'),
    BLACKBOX_CACHE: join(root, 'overview.json'), BLACKBOX_EVENT_CACHE: join(root, 'events'), BLACKBOX_SNAPSHOT_CACHE: join(root, 'snapshots'),
  }
  const old = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]))
  Object.assign(process.env, env)
  try {
    const dir = join(env['CODEX_SESSIONS_DIR']!, '2026', '12', '04')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'rollout-2026-12-04T00-00-00-outcomes.jsonl')
    const rows = [
      { type: 'function_call', name: 'shell', call_id: 'unknown' },
      { type: 'function_call_output', call_id: 'unknown', output: 'a.ts' },
      { type: 'function_call', name: 'shell', call_id: 'pending' },
      { type: 'function_call_output', call_id: 'orphan', output: 'Process exited with code 0\nFinal output:\nok' },
    ]
    writeFileSync(file, rows.map((payload, i) => JSON.stringify({ timestamp: `2026-12-04T00:00:0${i}Z`, type: 'response_item', payload })).join('\n') + '\n')
    const quiet = new Date(Date.now() - 300_000)
    utimesSync(file, quiet, quiet)
    const session = discoverAll()[0]!
    const first = getSessionEvents(session)
    const second = getSessionEvents(session)
    assert.equal(first.cached, false)
    assert.equal(second.cached, true)
    const ix = buildIndex(second.events)
    const state = seek(ix, ix.duration)
    assert.equal(state.stats.toolSuccesses, 1)
    assert.equal(state.stats.toolUnknowns, 1)
    assert.deepEqual(ix.spans.map((span) => [span.ok, span.end]), [[undefined, 1000], [undefined, null]])

    const cold = computeOverview(loadPricing())
    const hot = computeOverview(loadPricing())
    assert.equal(cold.scanned, 1)
    assert.equal(hot.scanned, 0)
    assert.deepEqual(hot.rows, cold.rows)
    assert.equal(hot.rows[0]!.toolSuccesses, 1)
    assert.equal(hot.rows[0]!.toolUnknowns, 1)
    assert.equal(hot.rows[0]!.toolPending, 1)

    const opts = { full: false, tailBytes: 8 * 1024 * 1024 }
    const snapshot = {
      v: 2, duration: ix.duration, query: DEFAULT_SNAPSHOT_QUERY, meta: { eventCount: ix.events.length }, series: { buckets: [] },
      state: { state, attribution: {} }, spans: { from: 0, to: ix.duration, count: ix.spans.length, spans: ix.spans },
      events: { from: 0, to: ix.duration, count: ix.events.length, events: ix.events },
    }
    assert.equal(writeSnapshot(session, opts, snapshot), true)
    const restored = readSnapshot(session, opts)!
    assert.equal((restored.state.state as typeof state).stats.toolUnknowns, 1)
    const restoredSpans = restored.spans.spans as typeof ix.spans
    assert.equal(restoredSpans[0]!.ok, undefined)
    assert.equal(restoredSpans[1]!.end, null)

    // 旧解码默认把返回全标成功，旧快照/总览没有三态字段；不能复用。
    const cacheFile = join(env['BLACKBOX_EVENT_CACHE']!, readdirSync(env['BLACKBOX_EVENT_CACHE']!)[0]!)
    writeFileSync(cacheFile, gzipSync(JSON.stringify({ v: 3, events: second.events })))
    assert.equal(readEvents(session, opts), undefined)
    const snapshotFile = join(env['BLACKBOX_SNAPSHOT_CACHE']!, `${cacheKey(session, opts, 'snapshot')}.json.gz`)
    writeFileSync(snapshotFile, gzipSync(JSON.stringify({ ...snapshot, v: 1 })))
    assert.equal(readSnapshot(session, opts), undefined)
    writeFileSync(env['BLACKBOX_CACHE']!, JSON.stringify({ version: 5, entries: { [file]: { toolCalls: 2, toolFails: 0 } } }))
    assert.deepEqual(loadCache(), {})
  } finally {
    for (const key of Object.keys(env)) {
      if (old[key] === undefined) delete process.env[key]
      else process.env[key] = old[key]
    }
    rmSync(root, { recursive: true, force: true })
  }
})

for (const kind of ['events', 'snapshot'] as const) {
  test(`调用与序号语义：旧 v5 ${kind} 缓存不能恢复过期投影`, () => {
    const root = mkdtempSync(join(tmpdir(), 'bb-old-semantics-cache-'))
    const envKey = kind === 'events' ? 'BLACKBOX_EVENT_CACHE' : 'BLACKBOX_SNAPSHOT_CACHE'
    const old = process.env[envKey]
    process.env[envKey] = root
    try {
      const session = {
        runtime: 'codex' as const, adapter: 'codex-session', sessionId: 's', project: 'synthetic',
        file: join(root, 'synthetic.jsonl'), format: 'jsonl' as const, size: 1, mtime: Date.now() - 300_000,
      }
      const opts = { full: false, tailBytes: 8 * 1024 * 1024 }
      const event = { v: 1, seq: 0, t: 1000, run: 'r', session: 's', agent: 'a', kind: 'error', data: {} }
      const payload = kind === 'events'
        ? { v: 5, events: [event], diagnostics: createDiagnostics(false) }
        : {
          v: 5, duration: 1000, query: DEFAULT_SNAPSHOT_QUERY,
          meta: { failureCount: 1, tools: { wrongTool: { fails: 1 } } }, series: { buckets: [] },
          state: { state: { seq: Number.MAX_SAFE_INTEGER }, attribution: {} },
          spans: { from: 0, to: 1000, count: 1, spans: [{ call: 'shared', agent: 'same-name', end: null }] },
          events: { from: 0, to: 1000, count: 1, events: [event] },
        }
      writeFileSync(join(root, `${cacheKey(session, opts, kind === 'events' ? '' : 'snapshot')}.json.gz`), gzipSync(JSON.stringify(payload)))
      assert.equal(kind === 'events' ? readEvents(session, opts) : readSnapshot(session, opts), undefined)
    } finally {
      if (old === undefined) delete process.env[envKey]
      else process.env[envKey] = old
      rmSync(root, { recursive: true, force: true })
    }
  })
}
