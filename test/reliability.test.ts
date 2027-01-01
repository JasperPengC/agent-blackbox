import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import type { Event } from '../src/schema.ts'
import { analyzeReliabilitySession, classifyToolResult, scanReliability } from '../src/reliability.ts'
import { discoverAll, type Roots } from '../src/sources.ts'
import { decodeSessionWithDiagnostics, FULL_LOAD_LIMIT } from '../src/session-source.ts'
import { normalizedTool, normalizedProvider, normalizedFailureCode, normalizedFailureStatus } from '../web/reliability-labels.js'

const root = mkdtempSync(join(tmpdir(), 'bb-reliability-'))
after(() => rmSync(root, { recursive: true, force: true }))

const event = (seq: number, kind: Event['kind'], data: Record<string, unknown> = {}, extra: Partial<Event> = {}): Event => ({
  v: 1, seq, t: seq * 100, run: 'run', session: 'session', agent: 'agent', kind, data, ...extra,
})
function retryEvent(seq: number, phase: 'scheduled' | 'started', sourceSeq: number, retryId = 'retry-a'): Event {
  return event(seq, 'llm.retry', {
    phase,
    retryId,
    retry: 1,
    maxRetries: 3,
    provider: 'opencode-go',
    failure: { code: 'RATE_LIMIT', status: 429, message: 'SECRET_MARKER retry text' },
    source: { runtime: 'dsh', type: phase === 'scheduled' ? 'llm/retry' : 'llm/retry-started', seq: sourceSeq, turn: 2, step: 4 },
  })
}

function roots(base = root): Roots {
  return { dsh: join(base, 'dsh'), claude: join(base, 'claude'), codex: join(base, 'codex') }
}

function claudeSession(id: string, toolResult: { tool: string; error: boolean }, base = root): string {
  const dir = join(roots(base).claude, '-tmp-project')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${id}.jsonl`)
  const rows = [
    { type: 'assistant', sessionId: id, uuid: `uuid-${id}`, timestamp: '2026-01-01T00:00:00.000Z', message: { id: `message-${id}`, content: [{ type: 'tool_use', id: `call-${id}`, name: toolResult.tool, input: { command: 'SECRET_MARKER arg' } }, { type: 'text', text: 'SECRET_MARKER prompt' }] } },
    { type: 'user', sessionId: id, uuid: `uuid-user-${id}`, timestamp: '2026-01-01T00:00:01.000Z', message: { content: [{ type: 'tool_result', tool_use_id: `call-${id}`, is_error: toolResult.error, content: 'SECRET_MARKER output' }] } },
  ]
  writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
  return file
}

function dshSession(id: string, rows: Array<Record<string, unknown>>, base = root): string {
  const dir = join(roots(base).dsh, '--tmp-project--', id)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'session.v4.jsonl.zstd')
  const source = [{ type: 'session', version: 4, id, createdAt: 1_000_000 }, ...rows]
  writeFileSync(file, zstdCompressSync(Buffer.from(source.map((row) => JSON.stringify(row)).join('\n') + '\n')))
  return file
}

test('跨会话 reliability：只按稳定结构维度分组，失败重复计 session，不泄漏正文', () => {
  const base = mkdtempSync(join(tmpdir(), 'bb-reliability-sessions-'))
  try {
  claudeSession('one', { tool: 'bash', error: true }, base)
  claudeSession('two', { tool: 'bash', error: true }, base)
  const report = scanReliability({ roots: roots(base) })
  const failure = report.patterns.find((pattern) => pattern.kind === 'tool_failure')
  assert.ok(failure)
  assert.equal(failure.occurrenceCount, 2)
  assert.equal(failure.sessionCount, 2)
  assert.equal(failure.repeated, true)
  assert.equal(failure.dimensions.tool, 'bash')
  assert.equal(failure.evidence.length, 2)
  assert.ok(failure.evidence.every((item) => Number.isSafeInteger(item.seq)))
  assert.doesNotMatch(JSON.stringify(report), /SECRET_MARKER/)
  assert.doesNotMatch(failure.fingerprint, /SECRET_MARKER/)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('reliability coverage: DSH 全量源未消费到稳定 EOF 时阻断完整性', () => {
  const base = mkdtempSync(join(tmpdir(), 'bb-reliability-integrity-'))
  try {
    const file = dshSession('with-trailing-bytes', [], base)
    const bytes = readFileSync(file)
    writeFileSync(file, Buffer.concat([bytes, Buffer.from([0x00, 0x01])]))
    const report = scanReliability({ roots: roots(base), runtime: 'dsh' })
    assert.equal(report.coverage.discovered, 1)
    assert.equal(report.coverage.scanned, 1)
    assert.equal(report.coverage.full, 1)
    assert.equal(report.coverage.sourceIntegrityIssues, 1)
    assert.ok(report.coverage.warnings.includes('source_integrity_incomplete'))
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('tool result 三态 classifier：false 与 missing 不合并', () => {
  const failure = classifyToolResult(event(1, 'tool.result', { ok: false, error: 'SECRET_MARKER', code: 'E_DENIED', status: 403 }), 'claude-code', 'bash')
  const unknown = classifyToolResult(event(2, 'tool.result', { output: 'SECRET_MARKER' }), 'claude-code', 'bash')
  const success = classifyToolResult(event(3, 'tool.result', { ok: true }), 'claude-code', 'bash')
  assert.equal(failure?.kind, 'tool_failure')
  assert.equal(failure?.dimensions.failureCode, 'E_DENIED')
  assert.equal(failure?.dimensions.failureStatus, 403)
  assert.equal(unknown?.kind, 'tool_unknown')
  assert.equal(success, undefined)
  assert.doesNotMatch(JSON.stringify([failure, unknown]), /SECRET_MARKER/)
})

test('retry classifier：只配对完整 retry key，no activity 是有 observed-through 的 provisional 观察', () => {
  const complete = analyzeReliabilitySession({
    runtime: 'dsh', sessionId: 'real-session', file: '/private/path/session.zstd', partial: false,
    events: [event(0, 'run.start'), retryEvent(1, 'scheduled', 10), retryEvent(2, 'started', 11)],
  })
  const waiting = complete.find((pattern) => pattern.kind === 'retry_started_no_activity')
  assert.ok(waiting)
  assert.equal(waiting.occurrenceCount, 1)
  assert.equal(waiting.evidence[0]?.observedThroughSeq, 2)
  assert.equal(waiting.evidence[0]?.provisional, true)
  assert.equal(waiting.dimensions.provider, 'opencode-go')
  assert.equal(waiting.evidence[0]?.file, '/private/path/session.zstd', '本机 evidence 保留精确来源供跳转')
  assert.doesNotMatch(JSON.stringify(complete), /SECRET_MARKER/)

  const laterActivity = analyzeReliabilitySession({
    runtime: 'dsh', sessionId: 'real-session', file: '/private/path/session.zstd', partial: false,
    events: [event(0, 'run.start'), retryEvent(1, 'scheduled', 10), retryEvent(2, 'started', 11), event(3, 'llm.activity', { activity: 'message', source: { runtime: 'dsh', type: 'assistant/message', seq: 12, turn: 2, step: 4 } })],
  })
  assert.equal(laterActivity.some((pattern) => pattern.kind === 'retry_started_no_activity'), false)

  const partialStartedOnly = analyzeReliabilitySession({
    runtime: 'dsh', sessionId: 'real-session', file: '/private/path/session.zstd', partial: true,
    events: [retryEvent(0, 'started', 11)],
  })
  assert.equal(partialStartedOnly.some((pattern) => pattern.kind.startsWith('retry_')), false)
})

test('retry incomplete：完整 started-only 可计 issue，partial 可见完整 phase mismatch 才计', () => {
  const full = analyzeReliabilitySession({
    runtime: 'dsh', sessionId: 's', file: '/s.zstd', partial: false,
    events: [retryEvent(0, 'started', 11)],
  })
  assert.equal(full.filter((pattern) => pattern.kind === 'retry_incomplete').length, 1)

  const partialStartedOnly = analyzeReliabilitySession({
    runtime: 'dsh', sessionId: 's', file: '/s.zstd', partial: true,
    events: [retryEvent(0, 'started', 11)],
  })
  assert.equal(partialStartedOnly.some((pattern) => pattern.kind === 'retry_incomplete'), false)

  const partialMismatch = analyzeReliabilitySession({
    runtime: 'dsh', sessionId: 's', file: '/s.zstd', partial: true,
    events: [retryEvent(0, 'scheduled', 12), retryEvent(1, 'started', 11)],
  })
  assert.equal(partialMismatch.some((pattern) => pattern.kind === 'retry_incomplete'), true)
})

test('coverage reports raw and unscanned sessions instead of treating them as empty', () => {
  const base = mkdtempSync(join(tmpdir(), 'bb-reliability-coverage-'))
  try {
  const invalidDir = join(roots(base).dsh, '--tmp-project--', 'invalid')
  mkdirSync(invalidDir, { recursive: true })
  writeFileSync(join(invalidDir, 'session.v4.jsonl.zstd'), 'not zstd')
  claudeSession('valid-one', { tool: 'bash', error: true }, base)
  claudeSession('valid-two', { tool: 'bash', error: true }, base)
  dshSession('raw', [{ type: 'unrecognized/source-kind', seq: 1, time: 1_000_100, data: { token: 'SECRET_MARKER'.repeat(500) } }], base)
  dshSession('internal', [{ type: 'permission/preset', seq: 1, time: 1_000_100, data: { mode: 'SECRET_MARKER' } }], base)
  dshSession('surface', [{
    type: 'developer/message', seq: 1, time: 1_000_100, surfaceOp: 'append',
    data: {
      turn: 1, step: 1, headerSeq: 0,
      message: {
        id: 'private-message-id', role: 'developer', source: { kind: 'tool-registry' },
        content: [{ type: 'tool-addition', toolName: 'bash' }],
      },
    },
  }], base)
  const result = scanReliability({ roots: roots(base), limit: 1 })
  assert.equal(result.coverage.discovered, 6)
  assert.equal(result.coverage.scanned, 1)
  assert.equal(result.coverage.unscanned, 5)
  assert.equal(result.coverage.partial, 0)
  const full = scanReliability({ roots: roots(base), limit: 10 })
  assert.equal(full.coverage.scanned, 5)
  assert.equal(full.coverage.skipped, 1)
  assert.equal(full.coverage.rawEvents, 3, 'raw coverage 保留所有 raw 事件总数')
  assert.equal(full.coverage.opaqueRawEvents, 1, '已知内部遥测不计入 opaque coverage')
  assert.equal(full.coverage.truncatedEvents, 1)
  assert.ok(full.coverage.warnings.includes('opaque_raw_events_present'))
  assert.ok(full.coverage.warnings.includes('truncated_events_present'))
  assert.doesNotMatch(JSON.stringify(full), /SECRET_MARKER/)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('有限词表拒绝结构字段里的秘密、路径和自定义label，并保留常用工具与provider', () => {
  for (const secret of ['SECRET_MARKER', '/private/SECRET_MARKER', 'sk-secret-marker', 'https://private.example/token', 'a'.repeat(65)]) {
    assert.equal(normalizedTool(secret), 'other')
    assert.equal(normalizedProvider(secret), 'other')
    assert.equal(normalizedFailureCode(secret), 'other')
    const classified = classifyToolResult(event(1, 'tool.result', { ok: false, code: secret }), 'dsh', secret)
    assert.deepEqual(classified?.dimensions, { tool: 'other', failureCode: 'other' })
  }
  for (const value of [undefined, null, 1, {}, []]) {
    assert.equal(normalizedTool(value), undefined)
    assert.equal(normalizedProvider(value), undefined)
    assert.equal(normalizedFailureCode(value), undefined)
  }
  assert.equal(normalizedTool('Bash'), 'bash')
  assert.equal(normalizedTool('functions.exec_command'), 'exec_command')
  assert.equal(normalizedTool('functions.SECRET_MARKER'), 'other')
  assert.equal(normalizedTool('multi_tool_use.parallel'), 'parallel')
  assert.equal(normalizedProvider('OpenAI'), 'openai')
  assert.equal(normalizedProvider('opencode-go'), 'opencode-go')
  assert.equal(normalizedProvider('azure-openai'), 'azure')
  assert.equal(normalizedFailureCode('rate_limit_exceeded'), 'RATE_LIMIT_EXCEEDED')
  assert.equal(normalizedFailureCode('ECONNRESET'), 'ECONNRESET')
  assert.equal(normalizedFailureCode('429'), '429')
  assert.equal(normalizedFailureStatus(429), 429)
  assert.equal(normalizedFailureStatus(42), 'other')
  for (const normalize of [normalizedTool, normalizedProvider, normalizedFailureCode]) assert.equal(normalize('other'), 'other')
})

test('tool unknown保留三态，重复source observation不扩张计数或evidence', () => {
  for (const ok of [undefined, null, 0, 'false', {}]) {
    assert.equal(classifyToolResult(event(1, 'tool.result', { ok }), 'codex', 'functions.exec_command')?.kind, 'tool_unknown')
  }
  const result = event(1, 'tool.result', { ok: false }, { call: 'call' })
  const report = analyzeReliabilitySession({
    runtime: 'codex', sessionId: 's', file: '/s.jsonl', partial: false,
    events: [event(0, 'tool.call', { tool: 'functions.exec_command' }, { call: 'call' }), result, result, event(2, 'tool.result', { ok: false }, { call: 'call' })],
  })
  assert.equal(report.length, 1)
  assert.equal(report[0]?.dimensions.tool, 'exec_command')
  assert.equal(report[0]?.occurrenceCount, 2)
  assert.equal(report[0]?.sessionCount, 1)
  assert.equal(report[0]?.repeated, false)
  assert.equal(report[0]?.evidence.length, 2)
})

test('retry缺失关联键不猜配，重复phase每group只计一次，source seq异常不形成provisional', () => {
  const analyze = (events: Event[], partial = false) => analyzeReliabilitySession({ runtime: 'dsh', sessionId: 's', file: '/s.zstd', partial, events })
  for (const field of ['retryId', 'retry', 'turn', 'step']) {
    const phases = [retryEvent(0, 'scheduled', 10), retryEvent(1, 'started', 11)]
    for (const phase of phases) {
      if (field === 'retryId' || field === 'retry') delete phase.data[field]
      else delete (phase.data['source'] as Record<string, unknown>)[field]
    }
    const patterns = analyze(phases)
    assert.equal(patterns.some((pattern) => pattern.kind === 'retry_started_no_activity'), false, field)
    assert.equal(patterns.reduce((count, pattern) => count + pattern.occurrenceCount, 0), 2, field)
    assert.deepEqual(analyze(phases, true), [], field)
  }
  const duplicates = analyze([retryEvent(0, 'scheduled', 10), retryEvent(1, 'scheduled', 10), retryEvent(2, 'started', 11)])
  assert.equal(duplicates.length, 1)
  assert.equal(duplicates[0]?.dimensions.retryIssue, 'duplicate_phase')
  assert.equal(duplicates[0]?.occurrenceCount, 1)
  for (const sourceSeq of [10, 9, undefined]) {
    const started = retryEvent(1, 'started', 11)
    ;(started.data['source'] as Record<string, unknown>)['seq'] = sourceSeq
    const patterns = analyze([retryEvent(0, 'scheduled', 10), started])
    assert.equal(patterns.length, 1)
    assert.equal(patterns[0]?.kind, 'retry_incomplete')
  }
})

test('retry按source seq封闭activity窗口，相同timestamp和跨session不改变归属', () => {
  const activity = event(5, 'llm.activity', { activity: 'attempt', source: { runtime: 'dsh', type: 'assistant/attempt', seq: 22, turn: 2, step: 4 } })
  const phases = [retryEvent(0, 'scheduled', 10), retryEvent(1, 'started', 11), retryEvent(2, 'scheduled', 20, 'retry-b'), retryEvent(3, 'started', 21, 'retry-b'), activity]
  for (const phase of phases) phase.t = 1
  const patterns = analyzeReliabilitySession({ runtime: 'dsh', sessionId: 's', file: '/s.zstd', partial: false, events: phases })
  assert.equal(patterns.length, 1)
  assert.equal(patterns[0]?.kind, 'retry_started_no_activity')
  assert.equal(patterns[0]?.occurrenceCount, 1)
  assert.equal(patterns[0]?.evidence[0]?.seq, 1)
  assert.equal(patterns[0]?.evidence[0]?.observedThroughSeq, 5)
  const childStart = retryEvent(1, 'started', 11)
  childStart.session = 'child'
  const isolated = analyzeReliabilitySession({ runtime: 'dsh', sessionId: 's', file: '/s.zstd', partial: false, events: [retryEvent(0, 'scheduled', 10), childStart] })
  assert.equal(isolated.some((pattern) => pattern.kind === 'retry_started_no_activity'), false)
  assert.equal(isolated[0]?.kind, 'retry_incomplete')
})

test('未知raw、truncated或decoder issue可能隐藏activity时不生成provisional；已知内部遥测不阻断', () => {
  const phases = [retryEvent(0, 'scheduled', 10), retryEvent(1, 'started', 11)]
  for (const input of [
    { events: [...phases, event(2, 'raw', { stream: 'dsh-unknown', line: 'SECRET_MARKER' })] },
    { events: phases, diagnostics: { rawEvents: 0, truncatedEvents: 1, issues: [] } },
    { events: phases, diagnostics: { rawEvents: 0, truncatedEvents: 0, issues: [{ line: 1, error: 'SECRET_MARKER' }] } },
  ]) {
    const patterns = analyzeReliabilitySession({ runtime: 'dsh', sessionId: 's', file: '/s.zstd', partial: false, ...input })
    assert.deepEqual(patterns, [])
  }
  const knownInternal = analyzeReliabilitySession({
    runtime: 'dsh', sessionId: 's', file: '/s.zstd', partial: false,
    events: [
      ...phases,
      event(2, 'raw', { stream: 'dsh-internal', line: 'permission/preset' }),
      event(3, 'raw', { stream: 'dsh-internal', line: 'web/deepseek-search-llm-request' }),
      event(4, 'raw', { stream: 'dsh-internal', line: 'session/title-llm-request' }),
      event(5, 'raw', { stream: 'dsh-schema-projected', line: 'developer/message' }),
      event(6, 'raw', { stream: 'dsh-schema-projected', line: 'model/selection' }),
    ],
    diagnostics: { rawEvents: 5, truncatedEvents: 0, issues: [] },
  })
  assert.deepEqual(knownInternal.map((pattern) => pattern.kind), ['retry_started_no_activity'])
})

test('默认覆盖当前268会话，evidence限制和排序保持稳定', () => {
  const base = mkdtempSync(join(tmpdir(), 'bb-reliability-default-limit-'))
  try {
    for (let i = 0; i < 268; i++) claudeSession(`session-${String(i).padStart(3, '0')}`, { tool: 'Bash', error: true }, base)
    const report = scanReliability({ roots: roots(base) })
    assert.equal(report.coverage.discovered, 268)
    assert.equal(report.coverage.scanned, 268)
    assert.equal(report.coverage.unscanned, 0)
    assert.equal(report.patterns[0]?.occurrenceCount, 268)
    assert.equal(report.patterns[0]?.sessionCount, 268)
    assert.equal(report.patterns[0]?.evidence.length, 12)
    assert.deepEqual(report.patterns[0]?.evidence.map((item) => item.sessionId), Array.from({ length: 12 }, (_, i) => `session-${String(i).padStart(3, '0')}`))
    assert.equal(scanReliability({ roots: roots(base), evidenceLimit: 1 }).patterns[0]?.evidence.length, 1)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('tail覆盖单独计量，伪装成jsonl的目录计skipped', () => {
  const base = mkdtempSync(join(tmpdir(), 'bb-reliability-tail-'))
  try {
    const file = claudeSession('tail', { tool: 'bash', error: true }, base)
    writeFileSync(file, ' '.repeat(FULL_LOAD_LIMIT) + '\n' + readFileSync(file, 'utf8'))
    mkdirSync(join(roots(base).claude, '-tmp-project', 'directory.jsonl'))
    const report = scanReliability({ roots: roots(base) })
    assert.equal(report.coverage.discovered, 2)
    assert.equal(report.coverage.scanned, 1)
    assert.equal(report.coverage.skipped, 1)
    assert.equal(report.coverage.full, 0)
    assert.equal(report.coverage.tail, 1)
    assert.equal(report.coverage.partial, 1)
    assert.ok(report.coverage.warnings.includes('partial_tail_unread_head'))
    assert.ok(report.coverage.warnings.includes('some_sessions_unreadable'))
    assert.equal(report.patterns[0]?.occurrenceCount, 1)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('可靠性扫描完整读取 oversized DSH 会话，普通会话视图仍保留 tail 快速路径', () => {
  const base = mkdtempSync(join(tmpdir(), 'bb-reliability-dsh-full-'))
  try {
    const payload = randomBytes(FULL_LOAD_LIMIT + 4 * 1024 * 1024).toString('base64')
    const dir = join(roots(base).dsh, '--tmp-project--', 'oversized')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'session.v4.jsonl.zstd')
    const source = [
      JSON.stringify({ type: 'session', version: 4, id: 'oversized', createdAt: 1_000_000 }),
      JSON.stringify({ type: 'unknown/test-event', seq: 1, time: 1_000_100, data: { payload } }),
      '',
    ].join('\n')
    writeFileSync(file, zstdCompressSync(Buffer.from(source)))
    const session = discoverAll(roots(base)).find((item) => item.file === file)
    assert.ok(session)
    assert.ok(session.size > FULL_LOAD_LIMIT)

    const normalView = decodeSessionWithDiagnostics(session, false, 1)
    assert.equal(normalView.sourceIntegrity?.partial, true)

    const report = scanReliability({ roots: roots(base), runtime: 'dsh' })
    assert.equal(report.coverage.scanned, 1)
    assert.equal(report.coverage.full, 1)
    assert.equal(report.coverage.tail, 0)
    assert.equal(report.coverage.partial, 0)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('扫描DSH父子文件不合并或重复计数，结构化secret仅进入other', () => {
  const base = mkdtempSync(join(tmpdir(), 'bb-reliability-owner-'))
  try {
    const rows = [
      { type: 'tool/call', seq: 1, time: 1_000_100, data: { callId: 'call', name: 'SECRET_MARKER', arguments: '{}' } },
      { type: 'tool/result', seq: 2, time: 1_000_200, data: { message: { toolCallId: 'call', isError: true, content: [{ type: 'text', text: 'SECRET_MARKER' }] } } },
    ]
    dshSession('parent', [{ type: 'subagent/catalog', seq: 0, time: 1_000_050, data: { childId: 'child' } }, ...rows], base)
    dshSession('child', rows, base)
    const report = scanReliability({ roots: roots(base) })
    const failure = report.patterns.find((pattern) => pattern.kind === 'tool_failure')
    assert.equal(failure?.occurrenceCount, 2)
    assert.equal(failure?.sessionCount, 2)
    assert.equal(failure?.dimensions.tool, 'other')
    assert.equal(failure?.evidence.length, 2)
    assert.doesNotMatch(JSON.stringify(report), /SECRET_MARKER/)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})
