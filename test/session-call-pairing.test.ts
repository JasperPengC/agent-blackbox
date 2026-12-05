import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildIndex, extendIndex, seek, type Index } from '../src/projector.ts'
import { buildStatsReport } from '../src/report.ts'
import { createRouter } from '../src/server.ts'
import type { Event } from '../src/schema.ts'

function sharedCalls(): Event[] {
  const rows: Array<Omit<Event, 'v' | 'seq' | 'run' | 'agent' | 'call'>> = [
    { t: 0, session: 'parent', kind: 'tool.call', data: { tool: 'parent-fail' } },
    { t: 10, session: 'child', kind: 'tool.call', data: { tool: 'child-success' } },
    { t: 20, session: 'parent', kind: 'tool.result', data: { ok: false } },
    { t: 30, session: 'child', kind: 'tool.result', data: { ok: true } },
    { t: 40, session: 'parent', kind: 'tool.call', data: { tool: 'parent-unknown' } },
    { t: 50, session: 'child', kind: 'tool.call', data: { tool: 'child-pending' } },
    { t: 60, session: 'parent', kind: 'tool.result', data: {} },
  ]
  return rows.map((row, seq) => ({ v: 1, seq, run: 'r', agent: 'same-name', call: 'shared', ...row }))
}

function assertPairing(ix: Index): void {
  assert.deepEqual(ix.derived.tools, {
    'parent-fail': { calls: 1, successes: 0, fails: 1, unknowns: 0, ms: 20 },
    'child-success': { calls: 1, successes: 1, fails: 0, unknowns: 0, ms: 20 },
    'parent-unknown': { calls: 1, successes: 0, fails: 0, unknowns: 1, ms: 20 },
    'child-pending': { calls: 1, successes: 0, fails: 0, unknowns: 0, ms: 0 },
  })
  assert.deepEqual(ix.spans.map((span) => [span.session, span.call, span.tool, span.start, span.end, span.ok]), [
    ['parent', 'shared', 'parent-fail', 0, 20, false],
    ['child', 'shared', 'child-success', 10, 30, true],
    ['parent', 'shared', 'parent-unknown', 40, 60, undefined],
    ['child', 'shared', 'child-pending', 50, null, undefined],
  ])
  const state = seek(ix, ix.duration)
  assert.deepEqual([
    state.stats.toolCalls, state.stats.toolSuccesses, state.stats.toolFails,
    state.stats.toolUnknowns, state.stats.toolPending,
  ], [4, 1, 1, 1, 1])
  assert.equal(state.agents['parent']!.fails, 1)
  assert.equal(state.agents['parent']!.unknowns, 1)
  assert.equal(state.agents['child']!.successes, 1)
  const prefix = seek(ix, 20)
  assert.deepEqual([prefix.stats.toolSuccesses, prefix.stats.toolFails, prefix.stats.toolUnknowns, prefix.stats.toolPending], [0, 1, 0, 1])
  const report = buildStatsReport(ix)
  assert.deepEqual([
    report.totals.toolCalls, report.totals.toolSuccesses, report.totals.toolFails,
    report.totals.toolUnknowns, report.totals.toolPending,
  ], [4, 1, 1, 1, 1])
  assert.deepEqual(Object.fromEntries(report.tools.map((tool) => [tool.tool, tool.pending])), {
    'parent-fail': 0, 'child-success': 0, 'parent-unknown': 0, 'child-pending': 1,
  })
}

test('工具配对：冷读按 session/call 区分同名 agent 的成功、失败、未知与等待', () => {
  assertPairing(buildIndex(sharedCalls(), { every: 2 }))
})

test('工具配对：增量返回与后续复用 ID 保持跨度、报告及检查点前缀一致', () => {
  const events = sharedCalls()
  const ix = buildIndex(events.slice(0, 2), { every: 2 })
  extendIndex(ix, events.slice(2, 5))
  extendIndex(ix, events.slice(5))
  assertPairing(ix)
})

test('CLI 等待：同一 session 重复开放 ID 时按投影开放调用计数，不累计历史跨度', () => {
  const events: Event[] = [
    { v: 1, seq: 0, t: 0, run: 'r', session: 's', agent: 'a', kind: 'tool.call', call: 'same', data: { tool: 'old' } },
    { v: 1, seq: 1, t: 10, run: 'r', session: 's', agent: 'a', kind: 'tool.call', call: 'same', data: { tool: 'current' } },
  ]
  const ix = buildIndex(events)
  assert.equal(seek(ix, ix.duration).stats.toolPending, 1)
  const report = buildStatsReport(ix)
  assert.equal(report.totals.toolPending, 1)
  assert.deepEqual(Object.fromEntries(report.tools.map((tool) => [tool.tool, tool.pending])), { old: 0, current: 1 })
  extendIndex(ix, [{ ...events[1]!, seq: 2, t: 20, kind: 'tool.result', data: { ok: true } }])
  assert.equal(buildStatsReport(ix).totals.toolPending, 0)
})

test('工具跨度：重复孤立返回不能覆盖已消费的调用跨度', () => {
  const call: Event = { v: 1, seq: 0, t: 0, run: 'r', session: 's', agent: 'a', kind: 'tool.call', call: 'same', data: { tool: 'shell' } }
  const first: Event = { ...call, seq: 1, t: 10, kind: 'tool.result', data: { ok: false } }
  const duplicate: Event = { ...first, seq: 2, t: 20, data: { ok: true } }
  const ix = buildIndex([call, first, duplicate])
  assert.deepEqual(ix.spans.map((span) => [span.end, span.ok]), [[10, false]])
  assert.deepEqual(ix.derived.tools['shell'], { calls: 1, successes: 0, fails: 1, unknowns: 0, ms: 10 })
  assert.equal(buildStatsReport(ix).totals.toolPending, 0)
})

test('HTTP 工具配对：跨 session 同 call 的实时状态、跨度和 stats 使用同一归属', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bb-call-pairing-'))
  const file = join(dir, 'synthetic.ndjson')
  const events = sharedCalls()
  writeFileSync(file, events.slice(0, 2).map((event) => JSON.stringify(event)).join('\n') + '\n')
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
    assert.equal((await get('/api/state')).state.stats.toolPending, 2)
    appendFileSync(file, events.slice(2).map((event) => JSON.stringify(event)).join('\n') + '\n')
    const state = (await get('/api/state')).state
    const report = await get('/api/stats')
    const spans = (await get('/api/spans')).spans
    assert.deepEqual([
      state.stats.toolCalls, state.stats.toolSuccesses, state.stats.toolFails,
      state.stats.toolUnknowns, state.stats.toolPending,
    ], [4, 1, 1, 1, 1])
    assert.equal(report.totals.toolPending, state.stats.toolPending)
    assert.deepEqual(spans.map((span: any) => [span.session, span.tool, span.end, span.ok]), [
      ['parent', 'parent-fail', 20, false], ['child', 'child-success', 30, true],
      ['parent', 'parent-unknown', 60, undefined], ['child', 'child-pending', null, undefined],
    ])
    assert.deepEqual(Object.fromEntries(report.tools.map((tool: any) => [tool.tool, [tool.successes, tool.fails, tool.unknowns, tool.pending]])), {
      'parent-fail': [0, 1, 0, 0], 'child-success': [1, 0, 0, 0],
      'parent-unknown': [0, 0, 1, 0], 'child-pending': [0, 0, 0, 1],
    })
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(dir, { recursive: true, force: true })
  }
})
