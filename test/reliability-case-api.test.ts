import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRouter } from '../src/server.ts'
import { verifyCaseBundle } from '../src/case-bundle.ts'

const root = mkdtempSync(join(tmpdir(), 'bb-case-api-'))
process.env['DSH_SESSIONS_DIR'] = join(root, 'dsh')
process.env['CLAUDE_PROJECTS_DIR'] = join(root, 'claude')
process.env['CODEX_SESSIONS_DIR'] = join(root, 'codex')
process.env['BLACKBOX_SNAPSHOT_CACHE'] = join(root, 'snapshots')
process.env['BLACKBOX_EVENT_CACHE'] = join(root, 'events')
after(() => rmSync(root, { recursive: true, force: true }))

test('插件前缀下下载脱敏用例，仅接受已发现会话和精确 seq', async () => {
  const dir = join(root, 'claude', '-tmp-project')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'synthetic-session.jsonl')
  writeFileSync(file, [
    { type: 'assistant', sessionId: 'SENSITIVE_MARKER', timestamp: '2026-01-01T00:00:00Z', message: { content: [{ type: 'tool_use', id: 'SENSITIVE_MARKER', name: 'bash', input: { command: 'SENSITIVE_MARKER' } }] } },
    { type: 'user', sessionId: 'SENSITIVE_MARKER', timestamp: '2026-01-01T00:00:01Z', message: { content: [{ type: 'tool_result', tool_use_id: 'SENSITIVE_MARKER', is_error: true, content: 'SENSITIVE_MARKER' }] } },
  ].map((row) => JSON.stringify(row)).join('\n') + '\n')
  const router = createRouter({ file, basePath: '/blackbox' })
  const server = createServer(router.handle)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  const get = (query: string) => fetch(`http://127.0.0.1:${address.port}/blackbox/api/case?${query}`)
  try {
    assert.equal((await get('file=/etc/passwd&seq=0')).status, 403)
    for (const seq of ['-1', '1.5', '1e2', '', '9007199254740992', '01']) {
      assert.equal((await get(`file=${encodeURIComponent(file)}&seq=${seq}`)).status, 400)
    }
    assert.equal((await get(`file=${encodeURIComponent(file)}&seq=0&seq=1`)).status, 400)
    assert.equal((await get(`file=${encodeURIComponent(file)}&seq=9999`)).status, 422)
    // Claude decoder emits session start before the call/result pair.
    const { decodeSessionWithDiagnostics } = await import('../src/session-source.ts')
    const { discoverAll } = await import('../src/sources.ts')
    const selected = discoverAll().find((item) => item.file === file)!
    const result = decodeSessionWithDiagnostics(selected, false, 1).events.find((event) => event.kind === 'tool.result')!
    const response = await get(`file=${encodeURIComponent(file)}&seq=${result.seq}`)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-disposition')!, /^attachment; filename="case-[a-f0-9]+\.blackbox-case\.json"$/)
    const text = await response.text()
    assert.doesNotMatch(text, /SENSITIVE_MARKER|synthetic-session|tmp-project/)
    const bundle = JSON.parse(text)
    assert.equal(verifyCaseBundle(bundle).ok, true)
    assert.equal(bundle.assertion.kind, 'tool_failure')
    assert.equal(bundle.assertion.occurrences, 1)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
