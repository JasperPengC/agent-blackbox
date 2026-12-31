import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = mkdtempSync(join(tmpdir(), 'bb-reliability-cli-'))
after(() => rmSync(root, { recursive: true, force: true }))
const env = { ...process.env, DSH_SESSIONS_DIR: join(root, 'dsh'), CLAUDE_PROJECTS_DIR: join(root, 'claude'), CODEX_SESSIONS_DIR: join(root, 'codex') }
const cliFile = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
function run(args: string[]) {
  return spawnSync(process.execPath, [cliFile, 'reliability', ...args], { encoding: 'utf8', env })
}
function fixture(name: string, count = 1, extraCoverage: Record<string, unknown> = {}) {
  const file = join(root, `${name}.json`)
  writeFileSync(file, JSON.stringify({ schemaVersion: 3, patterns: [{ fingerprint: 'rp-00000000000000000000000000000001', runtime: 'claude-code', kind: 'tool_failure', dimensions: { tool: 'bash' }, occurrenceCount: count, sessionCount: 1, repeated: false }], coverage: { discovered: 1, scanned: 1, skipped: 0, partial: 0, unscanned: 0, full: 1, tail: 0, rawEvents: 0, opaqueRawEvents: 0, truncatedEvents: 0, decoderIssues: 0, sourceIntegrityIssues: 0, warnings: [], ...extraCoverage } }))
  return file
}

test('reliability snapshot 扫描真实fixture并新建0600匿名文件，禁止覆盖', () => {
  const dir = join(env.CLAUDE_PROJECTS_DIR, '-private-project')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SECRET_SESSION.jsonl'), [
    { type: 'assistant', sessionId: 'SECRET_SESSION', timestamp: '2026-01-01T00:00:00.000Z', message: { content: [{ type: 'tool_use', id: 'call', name: 'Bash', input: { command: 'SECRET_COMMAND' } }] } },
    { type: 'user', sessionId: 'SECRET_SESSION', timestamp: '2026-01-01T00:00:01.000Z', message: { content: [{ type: 'tool_result', tool_use_id: 'call', is_error: true, content: 'SECRET_OUTPUT' }] } },
  ].map((row) => JSON.stringify(row)).join('\n') + '\n')
  const out = join(root, 'snapshot.blackbox-reliability.json')
  const result = run(['snapshot', '--out', out, '--runtime', 'claude-code', '--limit', '2'])
  assert.equal(result.status, 0, result.stderr)
  const text = readFileSync(out, 'utf8')
  const parsed = JSON.parse(text)
  assert.equal(parsed.schemaVersion, 3)
  assert.equal(parsed.patterns[0]?.occurrenceCount, 1)
  assert.equal(parsed.patterns[0]?.runtime, 'claude-code')
  assert.doesNotMatch(text, /SECRET|private-project|sessionId|evidence|timestamp/)
  assert.equal(statSync(out).mode & 0o777, 0o600)
  assert.ok(text.endsWith('\n'))
  assert.equal(run(['snapshot', '--out', out]).status, 2)
  assert.equal(readFileSync(out, 'utf8'), text)
  const compared = run(['compare', '--before', out, '--after', out, '--same-session-set', '--json', '--fail-on-increase'])
  assert.equal(compared.status, 0, compared.stderr)
  assert.equal(JSON.parse(compared.stdout).patterns[0]?.change, 'unchanged')
})

test('reliability compare 要求确认同一会话集合，门禁以0通过、1增长、2不可比', () => {
  const before = fixture('before')
  const after = fixture('after', 2)
  const beforeText = readFileSync(before, 'utf8')
  const unconfirmed = run(['compare', '--before', before, '--after', after, '--json', '--fail-on-increase'])
  assert.equal(unconfirmed.status, 2)
  assert.ok(JSON.parse(unconfirmed.stdout).warnings.includes('session_set_unverified'))
  const increased = run(['compare', '--before', before, '--after', after, '--same-session-set', '--json', '--fail-on-increase'])
  assert.equal(increased.status, 1, increased.stderr)
  assert.equal(JSON.parse(increased.stdout).patterns[0]?.delta, 1)
  assert.equal(run(['compare', '--before', before, '--after', before, '--same-session-set', '--fail-on-increase']).status, 0)
  assert.equal(run(['compare', '--before', before, '--after', after]).status, 0)
  const raw = fixture('raw', 1, { rawEvents: 1 })
  const incompatible = run(['compare', '--before', before, '--after', raw, '--same-session-set', '--json', '--fail-on-increase'])
  assert.equal(incompatible.status, 2)
  assert.equal(JSON.parse(incompatible.stdout).comparable, false)
  assert.equal(run(['compare', '--before', before, '--after', raw, '--same-session-set', '--json']).status, 0)
  const invalid = join(root, 'invalid.json')
  writeFileSync(invalid, '{"schemaVersion":2}')
  assert.equal(run(['compare', '--before', before, '--after', invalid, '--fail-on-increase']).status, 2)
  assert.equal(readFileSync(before, 'utf8'), beforeText)
})

test('reliability CLI 拒绝畸形JSON、未知参数和无效扫描范围，不打印文件内容', () => {
  const invalid = join(root, 'SECRET_PATH.json')
  writeFileSync(invalid, '{SECRET_BODY')
  for (const args of [
    ['compare', '--before', invalid, '--after', invalid], ['compare', '--before', invalid], ['compare', '--before', invalid, '--after', invalid, '--unknown'],
    ['snapshot'], ['snapshot', '--out', join(root, 'invalid-limit.json'), '--limit', '2oops'],
    ['snapshot', '--out', join(root, 'invalid-runtime.json'), '--runtime', 'invalid'],
    ['snapshot', '--out', join(root, 'unknown.json'), '--unknown'], ['unknown'],
  ]) {
    const result = run(args)
    assert.equal(result.status, 2)
    assert.doesNotMatch(result.stdout + result.stderr, /SECRET_PATH|SECRET_BODY/)
  }
})
