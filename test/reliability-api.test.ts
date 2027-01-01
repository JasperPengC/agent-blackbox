import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scanReliability } from '../src/reliability.ts'
import { disposeReliability, reliabilitySnapshot } from '../src/reliability-async.ts'
import { createRouter } from '../src/server.ts'

const root = mkdtempSync(join(tmpdir(), 'bb-reliability-api-'))
process.env['DSH_SESSIONS_DIR'] = join(root, 'dsh')
process.env['CLAUDE_PROJECTS_DIR'] = join(root, 'claude')
process.env['CODEX_SESSIONS_DIR'] = join(root, 'codex')
process.env['BLACKBOX_SNAPSHOT_CACHE'] = join(root, 'snapshots')
process.env['BLACKBOX_EVENT_CACHE'] = join(root, 'event-cache')
after(() => {
  disposeReliability()
  rmSync(root, { recursive: true, force: true })
})
function addSession(id: string, tool = 'bash'): string {
  const dir = join(process.env['CLAUDE_PROJECTS_DIR']!, '-tmp-project')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${id}.jsonl`)
  const rows = [
    { type: 'assistant', sessionId: id, uuid: `${id}-a`, timestamp: '2026-01-01T00:00:00.000Z', message: { id: `${id}-m`, content: [{ type: 'tool_use', id: `${id}-call`, name: tool, input: { command: 'SECRET_MARKER' } }] } },
    { type: 'user', sessionId: id, uuid: `${id}-u`, timestamp: '2026-01-01T00:00:01.000Z', message: { content: [{ type: 'tool_result', tool_use_id: `${id}-call`, is_error: true, content: 'SECRET_MARKER error' }] } },
  ]
  writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
  return file
}

async function withServer(run: (get: (path: string) => Promise<Response>) => Promise<void>): Promise<void> {
  const router = createRouter({ file: addSession('server'), follow: false })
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

async function waitForReport(get: (path: string) => Promise<Response>, path = '/api/reliability'): Promise<{ report?: any; loading: boolean; error?: string }> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const response = await get(path)
    if (response.status !== 200) throw new Error(`reliability response status ${response.status}`)
    const body = await response.json()
    if (body.loading !== true || body.error) return body
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('reliability worker timed out in test')
}

test('reliability API：worker 返回 report/coverage，支持 runtime、refresh 和严格参数', async () => {
  addSession('second')
  await withServer(async (get) => {
    for (const query of ['limit=0', 'limit=501', 'limit=1.5', 'limit=1e2', 'limit=', 'runtime=unknown', 'runtime=dsh&runtime=codex', 'refresh=yes']) {
      assert.equal((await get(`/api/reliability?${query}`)).status, 400, query)
    }
    const initial = await get('/api/reliability?runtime=claude-code&limit=20')
    assert.equal(initial.status, 200)
    const initialBody = await initial.json()
    assert.equal(typeof initialBody.loading, 'boolean')
    const result = initialBody.loading ? await waitForReport(get, '/api/reliability?runtime=claude-code&limit=20') : initialBody
    assert.equal(result.loading, false)
    assert.equal(result.error, undefined)
    assert.equal(result.report.coverage.discovered, 2)
    assert.equal(result.report.coverage.scanned, 2)
    const pattern = result.report.patterns.find((item: any) => item.kind === 'tool_failure')
    assert.equal(pattern.sessionCount, 2)
    assert.equal(pattern.repeated, true)
    assert.doesNotMatch(JSON.stringify(result), /SECRET_MARKER/)

    addSession('third')
    assert.equal(scanReliability({ runtime: 'claude-code', limit: 20 }).coverage.discovered, 3)
    const refreshed = await get('/api/reliability?runtime=claude-code&limit=20&refresh=1')
    assert.equal(refreshed.status, 200)
    const refreshedBody = await refreshed.json()
    const after = refreshedBody.loading ? await waitForReport(get, '/api/reliability?runtime=claude-code&limit=20') : refreshedBody
    assert.equal(after.loading, false)
    assert.equal(after.report.coverage.discovered, 3, JSON.stringify(after))

    addSession('private-label', 'SECRET_MARKER')
    for (let i = 0; i < 121; i++) addSession(`default-${i}`)
    const defaults = await waitForReport(get, '/api/reliability?runtime=claude-code')
    assert.equal(defaults.report.coverage.discovered, 125)
    assert.equal(defaults.report.coverage.scanned, 125, '默认API扫描不应停在120会话')
    assert.equal(defaults.report.coverage.unscanned, 0)
    assert.ok(defaults.report.patterns.some((item: any) => item.dimensions.tool === 'other'))
    assert.doesNotMatch(JSON.stringify(defaults), /SECRET_MARKER/)
  })
})

test('worker缓存隔离evidenceLimit，共用inflight且dispose后可重新扫描', async () => {
  const options = { runtime: 'claude-code' as const, evidenceLimit: 1 }
  const first = reliabilitySnapshot(options)
  const same = reliabilitySnapshot(options, true)
  assert.equal(first.loading, true)
  assert.equal(same.loading, true)
  const wait = async (evidenceLimit: number) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const result = reliabilitySnapshot({ runtime: 'claude-code', evidenceLimit })
      if (!result.loading) return result
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    throw new Error('reliability snapshot timed out')
  }
  const one = await wait(1)
  assert.equal(one.error, undefined)
  assert.equal(one.report?.patterns[0]?.evidence.length, 1)
  assert.strictEqual(reliabilitySnapshot(options), one)
  const two = await wait(2)
  assert.equal(two.error, undefined)
  assert.equal(two.report?.patterns[0]?.evidence.length, 2)
  disposeReliability()
  assert.equal(reliabilitySnapshot(options).loading, true)
  disposeReliability()
  const rescanned = await wait(1)
  assert.equal(rescanned.error, undefined)
  assert.equal(rescanned.report?.patterns[0]?.evidence.length, 1)
})
