import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { writePrivateFileExclusive } from '../src/safe-output.ts'

const root = mkdtempSync(join(tmpdir(), 'bb-case-cli-'))
after(() => rmSync(root, { recursive: true, force: true }))
const cli = resolve('src/cli.ts')
const secret = 'SECRET_MARKER_dont_print'
const rehash = (bundle: Record<string, unknown>): void => {
  const canonical = (value: unknown): string => Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : typeof value === 'object' && value !== null ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}` : JSON.stringify(value)
  const { caseId: _caseId, ...content } = bundle
  bundle['caseId'] = `case-${createHash('sha256').update(canonical(content)).digest('hex').slice(0, 32)}`
}
const env = { ...process.env, DSH_SESSIONS_DIR: join(root, 'dsh'), CLAUDE_PROJECTS_DIR: join(root, 'claude'), CODEX_SESSIONS_DIR: join(root, 'codex') }
const run = (...args: string[]) => spawnSync(process.execPath, [cli, 'case', ...args], { env, encoding: 'utf8' })
const fixture = join(root, 'source.ndjson')
writeFileSync(fixture, JSON.stringify({ v: 1, seq: 0, t: 900000, run: secret, session: secret, agent: secret, kind: 'tool.result', data: { ok: false, output: secret } }) + '\n')

test('CLI capture 写入0600文件，可复制到新目录离线verify且输出不泄漏', () => {
  const out = join(root, 'nested', 'case.blackbox-case.json')
  const captured = run('capture', '--file', fixture, '--seq', '0', '--out', out)
  assert.equal(captured.status, 0, captured.stderr + captured.stdout)
  assert.equal(statSync(out).mode & 0o777, 0o600)
  assert.doesNotMatch(readFileSync(out, 'utf8') + captured.stdout + captured.stderr, /SECRET_MARKER/)
  const moved = join(root, 'moved.json')
  copyFileSync(out, moved)
  const verified = run('verify', moved)
  assert.equal(verified.status, 0, verified.stderr + verified.stdout)
  assert.equal(JSON.parse(verified.stdout).ok, true)
})

test('CLI capture 不覆盖现有文件，不接受未知native source或不合法seq/path', () => {
  const out = join(root, 'already.json')
  writeFileSync(out, 'existing')
  assert.notEqual(run('capture', '--file', fixture, '--seq', '0', '--out', out).status, 0)
  assert.equal(readFileSync(out, 'utf8'), 'existing')
  const native = join(root, `${secret}.jsonl`)
  writeFileSync(native, '{}\n')
  const denied = run('capture', '--file', native, '--seq', '0', '--out', join(root, 'denied.json'))
  assert.notEqual(denied.status, 0)
  assert.doesNotMatch(denied.stderr + denied.stdout, /SECRET_MARKER/)
  for (const seq of ['-1', '1.5', '9007199254740992', secret]) {
    assert.notEqual(run('capture', '--file', fixture, '--seq', seq, '--out', join(root, 'invalid.json')).status, 0)
  }
  assert.notEqual(run('capture', '--file', fixture, '--seq', '0', '--out', `${root}/dir/../escape.json`).status, 0)
  assert.equal(existsSync(join(root, 'escape.json')), false)
})

test('CLI native source 必须由discoverAll精确发现并解码', () => {
  const dir = join(root, 'claude', '-tmp-project')
  mkdirSync(dir, { recursive: true })
  const native = join(dir, 'session.jsonl')
  writeFileSync(native, [
    { type: 'assistant', sessionId: secret, timestamp: '2026-01-01T00:00:00.000Z', message: { content: [{ type: 'tool_use', id: secret, name: 'bash', input: { command: secret } }] } },
    { type: 'user', sessionId: secret, timestamp: '2026-01-01T00:00:01.000Z', message: { content: [{ type: 'tool_result', tool_use_id: secret, is_error: true, content: secret }] } },
  ].map((row) => JSON.stringify(row)).join('\n') + '\n')
  // Claude adapter also emits lifecycle/status rows. Locate the tool result using the public decoder.
  const captured = spawnSync(process.execPath, ['--input-type=module', '-e', `import {discoverAll} from './src/sources.ts'; import {decodeSessionWithDiagnostics} from './src/session-source.ts'; const s=discoverAll().find(s=>s.file===process.argv[1]); console.log(decodeSessionWithDiagnostics(s,true).events.find(e=>e.kind==='tool.result').seq)`, native], { env, encoding: 'utf8' })
  assert.equal(captured.status, 0, captured.stderr)
  const out = join(root, 'native.json')
  const result = run('capture', '--file', native, '--seq', captured.stdout.trim(), '--out', out)
  assert.equal(result.status, 0, result.stderr + result.stdout)
  assert.equal(JSON.parse(readFileSync(out, 'utf8')).runtime, 'claude-code')
})

test('CLI verify mismatch、非法JSON和超限输入返回非零且错误不泄漏', () => {
  const out = join(root, 'mismatch.json')
  assert.equal(run('capture', '--file', fixture, '--seq', '0', '--out', out).status, 0)
  const bundle = JSON.parse(readFileSync(out, 'utf8'))
  bundle.assertion.occurrences = 0
  rehash(bundle)
  writeFileSync(out, JSON.stringify(bundle))
  const mismatch = run('verify', out)
  assert.notEqual(mismatch.status, 0)
  assert.equal(JSON.parse(mismatch.stdout).ok, false)
  for (const contents of [`{${secret}`, JSON.stringify({ extra: secret.repeat(30000) })]) {
    writeFileSync(out, contents)
    const invalid = run('verify', out)
    assert.notEqual(invalid.status, 0)
    assert.doesNotMatch(invalid.stdout + invalid.stderr, /SECRET_MARKER/)
  }
})

test('安全写入原子no-replace，既存目标与temp均不能被覆盖', () => {
  const out = join(root, 'safe', 'private.json')
  writePrivateFileExclusive(out, 'first')
  assert.throws(() => writePrivateFileExclusive(out, 'second'))
  assert.equal(readFileSync(out, 'utf8'), 'first')
  assert.deepEqual(readdirSync(join(root, 'safe')), ['private.json'])
  assert.equal(statSync(out).mode & 0o777, 0o600)
  assert.throws(() => writePrivateFileExclusive(`${root}/safe/../escape.json`, 'unsafe'))
})
