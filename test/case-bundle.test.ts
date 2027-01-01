import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import type { Event } from '../src/schema.ts'
import { createCaseBundle, parseCaseBundle, verifyCaseBundle } from '../src/case-bundle.ts'

const secret = 'SECRET_MARKER_private/path/key'
const rehash = (bundle: Record<string, unknown>): void => {
  const canonical = (value: unknown): string => Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : typeof value === 'object' && value !== null ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}` : JSON.stringify(value)
  const { caseId: _caseId, ...content } = bundle
  bundle['caseId'] = `case-${createHash('sha256').update(canonical(content)).digest('hex').slice(0, 32)}`
}
const event = (seq: number, kind: Event['kind'], data: Record<string, unknown> = {}, extra: Partial<Event> = {}): Event => ({
  v: 1, seq, t: 1_700_000_000_000 + seq * 20, run: secret, session: secret, agent: secret, kind, data, ...extra,
})
const retry = (seq: number, phase: 'scheduled' | 'started', extra: Record<string, unknown> = {}): Event => event(seq, 'llm.retry', {
  phase, retryId: secret, retry: 4, maxRetries: 8, provider: 'openai', delayMs: 300,
  failure: { code: 'RATE_LIMIT', status: 429, message: secret, credentials: secret },
  source: { runtime: 'dsh', type: phase === 'scheduled' ? 'llm/retry' : 'llm/retry-started', seq: seq + 400, turn: 77, step: 99, path: secret },
  ...extra,
})
const activity = (seq: number): Event => event(seq, 'llm.activity', {
  activity: 'message', text: secret,
  source: { runtime: 'dsh', type: 'assistant/message', seq: seq + 400, turn: 77, step: 99 },
})

test('tool failure case 只收录唯一最近 call/result，生成稳定本地序号和相对时间', () => {
  const events = [event(2, 'message.user', { text: secret }), event(10, 'tool.call', { tool: 'bash', input: secret, summary: secret }, { call: secret }), event(15, 'tool.result', { ok: false, output: secret, error: secret, code: 'E_DENIED', status: 403 }, { call: secret })]
  const bundle = createCaseBundle(events, 15, 'claude-code')
  assert.equal(bundle.runtime, 'claude-code')
  assert.deepEqual(bundle.events.map((e) => [e.seq, e.t, e.kind]), [[0, 0, 'tool.call'], [1, 100, 'tool.result']])
  assert.deepEqual(bundle.assertion, { kind: 'tool_failure', occurrences: 1 })
  assert.equal(verifyCaseBundle(bundle).ok, true)
  assert.deepEqual(parseCaseBundle(JSON.parse(JSON.stringify(bundle))), bundle)
  assert.equal(JSON.stringify(createCaseBundle(events, 15, 'claude-code')), JSON.stringify(bundle))
  assert.doesNotMatch(JSON.stringify(bundle), /SECRET_MARKER|1700000000000/)
  assert.match(bundle.caseId, /^case-[a-f0-9]{32}$/)
})

test('tool unknown 缺 call 返回固定 limitation，未知标签折叠 other', () => {
  const bundle = createCaseBundle([event(4, 'tool.result', { tool: secret, code: secret, status: 999, output: secret })], 4)
  assert.deepEqual(bundle.assertion, { kind: 'tool_unknown', occurrences: 1 })
  assert.ok(bundle.limitations.includes('missing_tool_call'))
  assert.equal(bundle.events[0]?.data['tool'], 'other')
  assert.equal(verifyCaseBundle(bundle).ok, true)
  assert.doesNotMatch(JSON.stringify(bundle), /SECRET_MARKER/)
})

test('完整 retry 三阶段 round-trip 使用同一 analyzer 验证 occurrences 0', () => {
  const bundle = createCaseBundle([retry(4, 'scheduled'), retry(8, 'started'), activity(10)], 8, 'dsh')
  assert.deepEqual(bundle.events.map((e) => e.kind), ['llm.retry', 'llm.retry', 'llm.activity'])
  assert.deepEqual(bundle.assertion, { kind: 'retry_started_no_activity', occurrences: 0 })
  assert.equal(verifyCaseBundle(bundle).ok, true)
  assert.deepEqual(createCaseBundle([retry(4, 'scheduled'), retry(8, 'started'), activity(10)], 10, 'dsh'), bundle)
  assert.doesNotMatch(JSON.stringify(bundle), /SECRET_MARKER/)
  const source = bundle.events[0]?.data['source'] as Record<string, unknown>
  assert.equal(source['seq'], 0)
  assert.equal(source['turn'], 0)
  assert.equal(source['step'], 0)
})

test('zero retry assertion 拒绝三阶段证据以外的额外 activity', () => {
  const bundle = createCaseBundle([retry(4, 'scheduled'), retry(8, 'started'), activity(10)], 8, 'dsh')
  const source = bundle.events[2]!.data['source'] as Record<string, unknown>
  bundle.events.push({
    ...bundle.events[2]!, seq: 3, t: bundle.events[2]!.t + 1,
    data: { ...bundle.events[2]!.data, source: { ...source, seq: 3 } },
  })
  const canonical = (value: unknown): string => Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : typeof value === 'object' && value !== null ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}` : JSON.stringify(value)
  bundle.pattern.fingerprint = `rp-${createHash('sha256').update(canonical({ kind: bundle.assertion.kind, runtime: bundle.runtime, events: bundle.events })).digest('hex').slice(0, 32)}`
  rehash(bundle as unknown as Record<string, unknown>)
  assert.equal(verifyCaseBundle(bundle).ok, false)
})

test('started-only retry 和没有 activity 的 retry 保留原分类与缺阶段 limitation', () => {
  const incomplete = createCaseBundle([retry(4, 'started')], 4, 'dsh')
  assert.deepEqual(incomplete.assertion, { kind: 'retry_incomplete', occurrences: 1 })
  assert.ok(incomplete.limitations.includes('missing_retry_scheduled'))
  assert.equal(verifyCaseBundle(incomplete).ok, true)
  const waiting = createCaseBundle([retry(4, 'scheduled'), retry(8, 'started')], 4, 'dsh')
  assert.deepEqual(waiting.assertion, { kind: 'retry_started_no_activity', occurrences: 1 })
  assert.ok(waiting.limitations.includes('missing_retry_activity'))
  assert.equal(verifyCaseBundle(waiting).ok, true)
})

test('retry 缺字段、重复阶段与逆序证据不能在脱敏时被修复', () => {
  const missing = retry(4, 'started')
  delete missing.data['retryId']
  const duplicate = [retry(4, 'scheduled'), retry(5, 'scheduled'), retry(8, 'started')]
  const backwards = [retry(4, 'scheduled'), retry(8, 'started')]
  ;(backwards[1]!.data['source'] as Record<string, unknown>)['seq'] = 1
  for (const events of [[missing], duplicate, backwards]) {
    const bundle = createCaseBundle(events, events[0]!.seq, 'dsh')
    assert.equal(bundle.assertion.kind, 'retry_incomplete')
    assert.equal(verifyCaseBundle(bundle).ok, true)
  }
})

test('parser 严格拒绝 envelope/data/nested 的未知字段与非枚举标签且错误不带输入', () => {
  const bundle = createCaseBundle([event(1, 'tool.result', { ok: false })], 1)
  const changes: Array<(copy: any) => void> = [
    (copy) => { copy.extra = secret },
    (copy) => { copy.events[0].path = secret },
    (copy) => { copy.events[0].data.output = secret },
    (copy) => { copy.events[0].data.tool = secret },
    (copy) => { copy.events[0].run = secret },
    (copy) => { copy.runtime = secret },
    (copy) => { copy.redactions.categories[secret] = 1 },
    (copy) => { copy.limitations.push(secret) },
    (copy) => { copy.pattern.kind = secret },
    (copy) => { copy.events[0].sourceSeq = 900 },
    (copy) => { copy.events[0].data.ok = true },
    (copy) => { copy.redactions.categories.content += 1 },
  ]
  for (const change of changes) {
    const copy = structuredClone(bundle)
    change(copy)
    assert.throws(() => parseCaseBundle(copy), (error: Error) => !error.message.includes('SECRET_MARKER'))
  }
  const retryBundle = createCaseBundle([retry(4, 'started')], 4, 'dsh')
  for (const field of ['provider', 'failure.code', 'source.type']) {
    const copy = structuredClone(retryBundle)
    const data = copy.events[0]!.data as any
    if (field === 'provider') data.provider = secret
    if (field === 'failure.code') data.failure.code = secret
    if (field === 'source.type') data.source.type = secret
    assert.throws(() => parseCaseBundle(copy))
  }
})

test('parser 拒绝 hostile input 上限，capture 不拼接无关事件', () => {
  const bundle = createCaseBundle([event(1, 'tool.result', { ok: false })], 1)
  const tooMany = structuredClone(bundle)
  tooMany.events = Array.from({ length: 65 }, (_, seq) => ({ ...bundle.events[0]!, seq }))
  assert.throws(() => parseCaseBundle(tooMany))
  assert.throws(() => parseCaseBundle({ ...bundle, extra: 'x'.repeat(256 * 1024) }))
  const unrelated = Array.from({ length: 100 }, (_, seq) => event(seq, 'message.user', { text: secret }))
  assert.equal(createCaseBundle([...unrelated, event(101, 'tool.result', { ok: false })], 101).events.length, 1)
})

test('缺 evidence、重复 seq、不支持事件和成功 result 使用固定安全错误', () => {
  for (const [events, selected] of [
    [[event(1, 'tool.result', { ok: false })], 2],
    [[event(1, 'tool.result', { ok: false }), event(1, 'tool.result', { ok: false })], 1],
    [[event(1, 'message.user', { text: secret })], 1],
    [[event(1, 'tool.result', { ok: true })], 1],
    [[event(1, 'llm.retry', { source: { runtime: 'dsh' }, phase: secret })], 1],
  ] as Array<[Event[], number]>) {
    assert.throws(() => createCaseBundle(events, selected), (error: Error) => !error.message.includes(secret))
  }
})

test('verify 检查实际分类和次数，不执行 bundle 内容', () => {
  const bundle = createCaseBundle([event(1, 'tool.result', { ok: false })], 1)
  bundle.assertion.occurrences = 0
  rehash(bundle as unknown as Record<string, unknown>)
  assert.equal(verifyCaseBundle(bundle).ok, false)
})

test('verify 拒绝 tool_failure occurrences=0 但证据中只有 tool.call', () => {
  const bundle = createCaseBundle([event(1, 'tool.result', { ok: false })], 1)
  bundle.events = [{ ...bundle.events[0]!, kind: 'tool.call', data: { tool: 'bash' } }]
  bundle.assertion.occurrences = 0
  rehash(bundle as unknown as Record<string, unknown>)
  assert.equal(verifyCaseBundle(bundle).ok, false)
})

test('verify 按 assertion fingerprint 精确计数，拒绝混入第二种 failure fingerprint', () => {
  const bundle = createCaseBundle([event(1, 'tool.result', { ok: false })], 1)
  bundle.events.push({
    ...bundle.events[0]!, seq: 1, t: 1,
    data: { ok: false, tool: 'read', code: 'E_DENIED' },
  })
  bundle.assertion.occurrences = 2
  rehash(bundle as unknown as Record<string, unknown>)
  assert.equal(verifyCaseBundle(bundle).ok, false)
})
