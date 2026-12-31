/**
 * DSH 实时链路测试。
 *
 * 这条链路是"有用"的全部来源，所以每一环都要钉死：
 *   多帧 zstd 解码 → 时间锚点 → 事件映射 → 增量索引等价性
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { zstdCompressSync } from 'node:zlib'

import { decodeFrames, SessionTailer } from '../src/live.ts'
import { dshAdapter } from '../src/adapters/dsh.ts'
import { buildIndex, extendIndex, seek, fold } from '../src/projector.ts'
import type { Draft } from '../src/schema.ts'
import { mkdtempSync, rmSync, writeFileSync, appendFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decodeSessionWithDiagnostics } from '../src/session-source.ts'
import type { SourceSession } from '../src/sources.ts'

const line = (o: Record<string, unknown>): string => JSON.stringify(o)

/** 造一段贴近真实 DSH 会话的日志（session 行没有 time，只有 createdAt） */
function sampleLines(): string[] {
  const t0 = 1_700_000_000_000
  return [
    line({ type: 'session', version: 4, id: 'session-test', createdAt: t0, cwd: '/repo', agentPreset: 'standard' }),
    line({ type: 'permission/preset', seq: 0, time: t0 + 10, data: { preset: 'workspace-write' } }),
    line({ type: 'turn/start', seq: 1, time: t0 + 20, data: { turn: 1 } }),
    line({
      type: 'user/message',
      seq: 2,
      time: t0 + 30,
      data: { content: [{ type: 'text', text: '帮我修个 bug' }], source: { kind: 'user' }, role: 'user', id: 'u1' },
    }),
    line({
      type: 'request/header',
      seq: 3,
      time: t0 + 40,
      data: { header: { config: { provider: 'opencode-go', model: 'deepseek-v4.1-flash' } } },
    }),
    line({
      type: 'assistant/message',
      seq: 4,
      time: t0 + 900,
      data: {
        turn: 1,
        step: 1,
        message: {
          role: 'assistant',
          content: [
            { type: 'reasoning', text: '先看下测试' },
            { type: 'text', text: '我来跑一下测试' },
            { type: 'tool-call', id: 'c1' },
          ],
        },
        usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 300 },
      },
    }),
    line({ type: 'tool/call', seq: 5, time: t0 + 950, data: { turn: 1, step: 1, callId: 'c1', name: 'bash', arguments: '{"command":"npm test"}' } }),
    line({
      type: 'tool/result',
      seq: 6,
      time: t0 + 4200,
      data: {
        turn: 1,
        step: 1,
        message: { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: '1 failing' }], isError: true },
      },
    }),
    line({ type: 'job/registered', seq: 7, time: t0 + 951, data: { jobId: 'b1', kind: 'bash' } }),
    line({ type: 'turn/end', seq: 8, time: t0 + 5000, data: { turn: 1, reason: { kind: 'completed' } } }),
    line({ type: 'session/title', seq: 9, time: t0 + 5100, data: { title: '修 bug', source: { kind: 'fallback' } } }),
  ]
}

function runAdapter(lines: string[]): Draft[] {
  const out: Draft[] = []
  const inst = dshAdapter.create({ session: 's', agent: 'lead', runtime: 'dsh' }, (d) => out.push(d))
  for (const l of lines) inst.onLine(l)
  return out
}

function compactionSummaryData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    compactionId: 'compaction-test',
    summary: [{ type: 'text', text: 'summary '.repeat(700) }],
    shadowedRange: { start: 1, end: 12 },
    shadowedSeqs: [1, 2, 3],
    shadowedTokenCount: 1200,
    provider: 'test-provider',
    model: 'test-model',
    rawOutput: [{ type: 'text', text: 'raw summary '.repeat(700) }],
    llmStreamCall: true,
    ...overrides,
  }
}

function developerMessageData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    turn: 3,
    step: 2,
    headerSeq: 8,
    message: {
      id: 'private-message-id',
      role: 'developer',
      source: { kind: 'tool-registry' },
      content: [
        { type: 'tool-addition', toolName: 'bash' },
        { type: 'tool-removal', toolName: 'browser' },
      ],
    },
    ...overrides,
  }
}

test('decodeFrames: 多帧拼接能一次解完', () => {
  const f1 = zstdCompressSync(Buffer.from('{"a":1}\n{"a":2}\n'))
  const f2 = zstdCompressSync(Buffer.from('{"a":3}\n'))
  const buf = Buffer.concat([f1, f2])
  const r = decodeFrames(buf)
  assert.equal(r.lines.length, 3)
  assert.equal(r.consumed, buf.length)
  assert.equal(r.partial, false)
  assert.equal(r.leadingBytes, false)
})

test('decodeFrames: 检出首帧前的未消费字节', () => {
  const frame = zstdCompressSync(Buffer.from('{"a":1}\n'))
  const r = decodeFrames(Buffer.concat([Buffer.from([0x00, 0x01]), frame]))
  assert.equal(r.leadingBytes, true)
  assert.equal(r.consumed, frame.length + 2)
  assert.equal(r.partial, false)
})

test('decodeFrames: zstd 帧后的游离字节不算已完整消费', () => {
  const frame = zstdCompressSync(Buffer.from('{"a":1}\n'))
  const r = decodeFrames(Buffer.concat([frame, Buffer.from([0x00, 0x01])]))
  assert.equal(r.partial, true)
  assert.equal(r.consumed, 0, '含游离后缀的帧不得推进完整性偏移')
  assert.deepEqual(r.lines, [])
})

test('decodeFrames: 最后一帧只写了一半时不推进偏移量', () => {
  const f1 = zstdCompressSync(Buffer.from('{"a":1}\n'))
  const f2 = zstdCompressSync(Buffer.from('{"a":2}\n{"a":3}\n'))
  const whole = Buffer.concat([f1, f2])
  // 砍掉第二帧的大半：追加写读到的半帧通常就是这个形态
  const truncated = whole.subarray(0, f1.length + Math.floor(f2.length * 0.6))
  const r = decodeFrames(truncated)
  assert.equal(r.partial, true)
  assert.equal(r.consumed, f1.length, '只应消费完整的第一帧')
  assert.equal(r.lines.length, 1)
})

test('SessionTailer: 追加写后能读到新增行（增量，不重读）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bb-tail-'))
  const file = join(dir, 'session.v4.jsonl.zstd')
  writeFileSync(file, zstdCompressSync(Buffer.from('{"a":1}\n')))
  const tailer = new SessionTailer(file)
  assert.deepEqual(tailer.poll(), ['{"a":1}'])
  assert.deepEqual(tailer.poll(), [])
  appendFileSync(file, zstdCompressSync(Buffer.from('{"a":2}\n{"a":3}\n')))
  assert.deepEqual(tailer.poll(), ['{"a":2}', '{"a":3}'])
  rmSync(dir, { recursive: true, force: true })
})

test('decodeSessionWithDiagnostics: 稳定且完整的 DSH 源标记为 complete', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bb-complete-'))
  const file = join(dir, 'session.v4.jsonl.zstd')
  writeFileSync(file, zstdCompressSync(Buffer.from(`${line({ type: 'session', version: 4, id: 's', createdAt: 1_700_000_000_000 })}\n`)))
  const st = statSync(file)
  const session: SourceSession = {
    runtime: 'dsh', adapter: 'dsh', sessionId: 's', project: dir, file, format: 'zstd-jsonl', size: st.size, mtime: st.mtimeMs,
  }
  const decoded = decodeSessionWithDiagnostics(session, true)
  assert.deepEqual(decoded.sourceIntegrity, {
    complete: true,
    from: 0,
    consumed: st.size,
    size: st.size,
    partial: false,
    leadingBytes: false,
    stable: true,
  })
  rmSync(dir, { recursive: true, force: true })
})

test('decodeSessionWithDiagnostics: 拒绝从非首字节开始或含半帧的 DSH 源', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bb-incomplete-'))
  const file = join(dir, 'session.v4.jsonl.zstd')
  const frame = zstdCompressSync(Buffer.from(`${line({ type: 'session', version: 4, id: 's', createdAt: 1_700_000_000_000 })}\n`))
  writeFileSync(file, Buffer.concat([Buffer.from([0x00]), frame]))
  const st = statSync(file)
  const session: SourceSession = {
    runtime: 'dsh', adapter: 'dsh', sessionId: 's', project: dir, file, format: 'zstd-jsonl', size: st.size, mtime: st.mtimeMs,
  }
  assert.equal(decodeSessionWithDiagnostics(session, true).sourceIntegrity?.complete, false)

  const partial = frame.subarray(0, Math.floor(frame.length * 0.6))
  writeFileSync(file, partial)
  const partialStat = statSync(file)
  const partialSession = { ...session, size: partialStat.size, mtime: partialStat.mtimeMs }
  const partialResult = decodeSessionWithDiagnostics(partialSession, true).sourceIntegrity
  assert.equal(partialResult?.complete, false)
  assert.equal(partialResult?.partial, true)
  rmSync(dir, { recursive: true, force: true })
})

test('decodeSessionWithDiagnostics: 拒绝与发现快照不一致的 DSH 源', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bb-stale-'))
  const file = join(dir, 'session.v4.jsonl.zstd')
  writeFileSync(file, zstdCompressSync(Buffer.from(`${line({ type: 'session', version: 4, id: 's', createdAt: 1_700_000_000_000 })}\n`)))
  const st = statSync(file)
  const session: SourceSession = {
    runtime: 'dsh', adapter: 'dsh', sessionId: 's', project: dir, file, format: 'zstd-jsonl', size: st.size + 1, mtime: st.mtimeMs,
  }
  const result = decodeSessionWithDiagnostics(session, true).sourceIntegrity
  assert.equal(result?.complete, false)
  assert.equal(result?.stable, false)
  rmSync(dir, { recursive: true, force: true })
})

test('decodeSessionWithDiagnostics: 完整稳定 DSH 源才投影上下文标记并保留错形团队事件族', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bb-context-'))
  const file = join(dir, 'session.v4.jsonl.zstd')
  const rows = [
    { type: 'session', version: 4, id: 's', createdAt: 1_700_000_000_000 },
    { type: 'approval/asked', seq: 1, time: 1_700_000_000_001, data: { id: 'SECRET_APPROVAL', toolName: 'read', reason: 'SECRET_REASON' } },
    { type: 'approval/decided', seq: 2, time: 1_700_000_000_002, data: { id: 'SECRET_APPROVAL', outcome: 'cancelled' } },
    { type: 'user/message', seq: 3, time: 1_700_000_000_003, surfaceOp: 'append', data: { id: 'u', role: 'user', source: { kind: 'user' }, content: [{ type: 'image', attachment: { id: 'SECRET_IMAGE' } }] } },
    { type: 'image/offload', seq: 4, time: 1_700_000_000_004, data: { targets: [{ seq: 3, imageIndexes: [0] }] } },
    { type: 'team/member', seq: 5, time: 1_700_000_000_005, data: { version: 2, teamId: 'SECRET_TEAM', member: { context: 'fork', description: 'SECRET_MEMBER_DESCRIPTION', id: 'SECRET_MEMBER', name: 'SECRET_NAME', phase: 'active', provider: 'SECRET_PROVIDER' } } },
    { type: 'team/message/queued', seq: 6, time: 1_700_000_000_006, data: { version: 2, teamId: 'SECRET_TEAM', message: { id: 'SECRET_MESSAGE', senderId: 'SECRET_SENDER', senderName: 'SECRET_SENDER_NAME', targetId: 'SECRET_TARGET', content: [{ type: 'text', text: 'SECRET_BODY' }] } } },
    { type: 'team/message/queued', seq: 7, time: 1_700_000_000_007, data: { version: 2, teamId: 'SECRET_TEAM', unexpected: true, message: { id: 'SECRET_BAD_MESSAGE', senderId: 'SECRET_SENDER', senderName: 'SECRET_SENDER_NAME', targetId: 'SECRET_TARGET', content: [{ type: 'text', text: 'SECRET_BAD_BODY' }] } } },
    { type: 'team/message/delivered', seq: 8, time: 1_700_000_000_008, data: { version: 2, teamId: 'SECRET_TEAM', messageId: 'SECRET_MESSAGE', targetId: 'SECRET_TARGET' } },
    { type: 'compaction/start', seq: 9, time: 1_700_000_000_009, data: { compactionId: 'SECRET_COMPACTION', turn: 1, sourceCommandId: 'SECRET_COMMAND' } },
    { type: 'compaction/end', seq: 10, time: 1_700_000_000_010, data: { compactionId: 'SECRET_COMPACTION', turn: 1, error: 'SECRET_COMPACTION_ERROR' } },
    { type: 'session/end-seed', seq: 11, time: 1_700_000_000_011, data: { inherited: true } },
    { type: 'session-log-deepseek/delivery-accepted', seq: 12, time: 1_700_000_000_012, data: { sessionFormatVersion: 4, sessionId: 'SECRET_DELIVERY_SESSION', throughSeq: 11 } },
  ]
  const encoded = zstdCompressSync(Buffer.from(`${rows.map(line).join('\n')}\n`))
  writeFileSync(file, encoded)
  const st = statSync(file)
  const session: SourceSession = {
    runtime: 'dsh', adapter: 'dsh', sessionId: 's', project: dir, file, format: 'zstd-jsonl', size: st.size, mtime: st.mtimeMs,
  }
  const decoded = decodeSessionWithDiagnostics(session, true)
  const projected = decoded.events.filter((event) => event.kind === 'raw' && event.data['stream'] === 'dsh-schema-projected')
  assert.equal(decoded.sourceIntegrity?.complete, true)
  assert.deepEqual(projected.map((event) => event.sourceSeq), [1, 2, 4, 5, 8, 9, 10, 11, 12])
  assert.deepEqual(projected.map((event) => event.data['line']), [
    'approval/asked', 'approval/decided', 'image/offload', 'team/member', 'team/message/delivered',
    'compaction/start', 'compaction/end', 'session/end-seed', 'session-log-deepseek/delivery-accepted',
  ])
  assert.deepEqual(projected[1]?.data['outcome'], 'cancelled')
  assert.deepEqual(projected[2]?.data['targets'], [{ seq: 3, imageIndexes: [0] }])
  assert.doesNotMatch(JSON.stringify(projected), /SECRET_APPROVAL|SECRET_REASON|SECRET_IMAGE|SECRET_TEAM|SECRET_MEMBER|SECRET_NAME|SECRET_PROVIDER|SECRET_MESSAGE|SECRET_SENDER|SECRET_TARGET|SECRET_BODY|SECRET_COMPACTION|SECRET_COMMAND|SECRET_COMPACTION_ERROR|SECRET_DELIVERY_SESSION/)
  const opaqueTeamRows = decoded.events.filter((event) => event.kind === 'raw' && event.data['stream'] === 'line')
  assert.equal(opaqueTeamRows.length, 2, 'malformed queued family remains opaque as a whole')
  assert.ok(opaqueTeamRows.some((event) => String(event.data['line']).includes('SECRET_BODY')))
  assert.ok(opaqueTeamRows.some((event) => String(event.data['line']).includes('SECRET_BAD_BODY')))

  const incomplete = { ...session, size: st.size + 1 }
  const rejected = decodeSessionWithDiagnostics(incomplete, true)
  assert.equal(rejected.sourceIntegrity?.complete, false)
  assert.equal(rejected.events.some((event) => event.kind === 'raw' && event.data['stream'] === 'dsh-schema-projected'), false)
  assert.equal(rejected.events.filter((event) => event.kind === 'raw' && event.data['stream'] === 'line').length, 11)
  rmSync(dir, { recursive: true, force: true })
})

test('dsh: 时间锚点正确（session 行没有 time 时不能退化成绝对时间戳）', () => {
  const drafts = runAdapter(sampleLines())
  const start = drafts.find((d) => d.kind === 'run.start')
  assert.equal(start?.t, 0)
  const sessionStart = drafts.find((d) => d.kind === 'session.start')
  assert.ok(sessionStart && typeof sessionStart.t === 'number')
  assert.ok((sessionStart!.t as number) < 1000, `session.start 的 t 应该是相对时间，实际 ${sessionStart!.t}`)
  const last = drafts[drafts.length - 1]!
  assert.ok((last.t as number) < 60_000, `相对时间轴不该超过 1 分钟，实际 ${last.t}`)
})

test('dsh: 事件映射与去重（tool-call 块不重复落地、job/* 不产生噪声）', () => {
  const drafts = runAdapter(sampleLines())
  const kinds = drafts.map((d) => d.kind)
  assert.equal(kinds.filter((k) => k === 'tool.call').length, 1, 'tool/call 只应出现一次')
  assert.equal(kinds.filter((k) => k === 'tool.result').length, 1)
  assert.equal(kinds.filter((k) => k === 'run.start').length, 1)
  // job/registered 与 tool 生命周期重复，不应变成 raw；只有配置类内部遥测保留"发生过"
  const rawLines = drafts.filter((d) => d.kind === 'raw').map((d) => String(d.data?.['line'] || ''))
  assert.equal(rawLines.filter((l) => l.startsWith('job/')).length, 0, 'job/* 不该落成 raw 噪声')
  assert.ok(rawLines.includes('permission/preset'), '内部遥测应当保留"发生过"的痕迹')

  const call = drafts.find((d) => d.kind === 'tool.call')!
  assert.equal(call.call, 'c1')
  assert.equal(call.data?.['tool'], 'bash')
  assert.deepEqual(call.data?.['input'], { command: 'npm test' })

  const result = drafts.find((d) => d.kind === 'tool.result')!
  assert.equal(result.data?.['ok'], false)
  assert.equal(result.data?.['error'], '1 failing')
})

test('dsh: 隐藏 LLM request 遥测显式标记为内部 raw', () => {
  const types = ['web/deepseek-search-llm-request', 'session/title-llm-request']
  const drafts = runAdapter(types.map((type, index) => line({ type, seq: index, time: 1_700_000_000_000 + index, data: { requestId: `request-${index}` } })))
  const raw = drafts.filter((draft) => draft.kind === 'raw')
  assert.deepEqual(raw.map((draft) => draft.data?.['stream']), ['dsh-internal', 'dsh-internal'])
  assert.deepEqual(raw.map((draft) => draft.data?.['line']), types)
})

test('dsh: compaction/summary 按已知 schema 字段投影模型调用事实，未知结构保留 raw', () => {
  const t0 = 1_700_000_000_000
  const session = line({ type: 'session', version: 4, id: 's', createdAt: t0 })
  const valid = runAdapter([
    session,
    line({ type: 'compaction/summary', seq: 9, time: t0 + 10, data: compactionSummaryData() }),
  ])
  const activity = valid.find((draft) => draft.kind === 'llm.activity')
  assert.equal(activity?.sourceSeq, 9)
  assert.deepEqual(activity?.data, {
    activity: 'message',
    source: { runtime: 'dsh', type: 'compaction/summary', seq: 9 },
  })
  assert.equal(valid.some((draft) => draft.kind === 'raw'), false, '长 summary 文本不应被复制进 reliability projection')

  const invalidCases: Record<string, unknown>[] = [
    compactionSummaryData({ llmStreamCall: false }),
    compactionSummaryData({ shadowedRange: { start: 12, end: 1 } }),
    compactionSummaryData({ summary: [{ type: 'unrecognized-block', text: 'x' }] }),
    compactionSummaryData({ futureSemanticField: true }),
  ]
  for (const data of invalidCases) {
    const drafts = runAdapter([
      session,
      line({ type: 'compaction/summary', seq: 9, time: t0 + 10, data }),
    ])
    assert.equal(drafts.some((draft) => draft.kind === 'llm.activity'), false)
    const raw = drafts.find((draft) => draft.kind === 'raw')
    assert.equal(raw?.data?.['truncated'], true, 'unknown or malformed summary must retain the existing coverage blocker')
    assert.equal(typeof raw?.data?.['originalLength'] === 'number' && raw.data['originalLength'] > 4000, true)
  }
  const unknownEnvelope = runAdapter([
    session,
    line({ type: 'compaction/summary', seq: 9, time: t0 + 10, data: compactionSummaryData(), futureEnvelopeField: true }),
  ])
  assert.equal(unknownEnvelope.some((draft) => draft.kind === 'llm.activity'), false)
  assert.equal(unknownEnvelope.find((draft) => draft.kind === 'raw')?.data?.['truncated'], true)
})

test('dsh: model/selection 仅投影已验证的下一步路由选择事实', () => {
  const t0 = 1_700_000_000_000
  const session = line({ type: 'session', version: 4, id: 's', createdAt: t0 })
  const event = {
    type: 'model/selection',
    seq: 14,
    time: t0 + 10,
    ignorable: true,
    data: { provider: 'private-provider-route', model: 'private-model-id', reasoningEffort: 'high' },
  }
  const drafts = runAdapter([session, line(event)])
  const marker = drafts.find((draft) => draft.data?.['line'] === 'model/selection')
  assert.deepEqual(marker, {
    kind: 'raw',
    sourceSeq: 14,
    t: 10,
    data: {
      stream: 'dsh-schema-projected',
      line: 'model/selection',
      source: { runtime: 'dsh', type: 'model/selection', seq: 14 },
    },
  })
  assert.doesNotMatch(JSON.stringify(marker), /private-provider-route|private-model-id|high/)
  assert.equal(drafts.filter((draft) => draft.kind === 'llm.activity').length, 0, '选择路由不是已发生的模型调用')
  assert.equal(drafts.filter((draft) => draft.kind === 'session.start').length, 1, '选择路由不能改写实际使用模型元数据')

  const invalid: Record<string, unknown>[] = [
    { provider: '', model: 'm' },
    { provider: 'p', model: '' },
    { provider: 'p', model: 'm', reasoningEffort: '' },
    { provider: 'p', model: 'm', reasoningEffort: 1 },
    { provider: 'p', model: 'm', futureField: true },
  ]
  for (const data of invalid) {
    const rejectedEvent = { type: 'model/selection', seq: 15, time: t0 + 11, data }
    const result = runAdapter([session, line(rejectedEvent)])
    assert.equal(result.some((draft) => draft.data?.['stream'] === 'dsh-schema-projected'), false)
    const raw = result.find((draft) => draft.kind === 'raw')
    assert.equal(raw?.data?.['line'], line(rejectedEvent))
    assert.equal(raw?.data?.['truncated'], undefined)
  }
  const invalidEnvelope = { type: 'model/selection', seq: 16, time: t0 + 12, futureEnvelopeField: true, data: { provider: 'p', model: 'm' } }
  const rejectedEnvelope = runAdapter([session, line(invalidEnvelope)])
  assert.equal(rejectedEnvelope.some((draft) => draft.data?.['stream'] === 'dsh-schema-projected'), false)
  assert.equal(rejectedEnvelope.find((draft) => draft.kind === 'raw')?.data?.['line'], line(invalidEnvelope))
})

test('dsh: developer/message 只投影已观察的 surface 元数据，不泄漏正文或关联 ID', () => {
  const t0 = 1_700_000_000_000
  const drafts = runAdapter([
    line({ type: 'session', version: 4, id: 's', createdAt: t0 }),
    line({ type: 'developer/message', seq: 12, time: t0 + 10, surfaceOp: 'append', data: developerMessageData() }),
  ])
  const marker = drafts.find((draft) => draft.data?.['line'] === 'developer/message')
  assert.deepEqual(marker, {
    kind: 'raw',
    sourceSeq: 12,
    t: 10,
    data: {
      stream: 'dsh-schema-projected',
      line: 'developer/message',
      source: { runtime: 'dsh', type: 'developer/message', seq: 12, turn: 3, step: 2 },
      surfaceOp: 'append',
      headerSeq: 8,
    },
  })
  assert.doesNotMatch(JSON.stringify(marker), /private-message-id|tool-addition|tool-removal|browser|bash/)
  assert.equal(marker?.data?.['truncated'], undefined)

  const removalOnly = runAdapter([
    line({ type: 'session', version: 4, id: 's', createdAt: t0 }),
    line({
      type: 'developer/message',
      seq: 12,
      time: t0 + 10,
      surfaceOp: 'append',
      data: developerMessageData({
        headerSeq: undefined,
        message: {
          id: 'private-message-id',
          role: 'developer',
          source: { kind: 'tool-registry' },
          content: [{ type: 'tool-removal', toolName: 'browser' }],
        },
      }),
    }),
  ])
  assert.equal(removalOnly.some((draft) => draft.data?.['stream'] === 'dsh-schema-projected'), true)
})

test('dsh: developer/message 未知 source、block 或额外字段继续保留为 raw', () => {
  const t0 = 1_700_000_000_000
  const valid = developerMessageData()
  const message = valid['message'] as Record<string, unknown>
  const invalidCases: Array<Record<string, unknown>> = [
    { ...valid, message: { ...message, source: { kind: 'future-source' } } },
    { ...valid, message: { ...message, content: [{ type: 'tool-call', id: 'c', name: 'bash', arguments: '{}' }] } },
    { ...valid, message: { ...message, futureField: true } },
    { ...valid, headerSeq: '8' },
    { ...valid, headerSeq: 12 },
    { ...valid, headerSeq: undefined },
    { ...valid, message: { ...message, content: [{ type: 'tool-addition', toolName: '' }] } },
    {
      ...valid,
      headerSeq: 8,
      message: { ...message, content: [{ type: 'tool-removal', toolName: 'browser' }] },
    },
    { ...valid, futurePayloadField: true },
  ]
  for (const data of invalidCases) {
    const event = {
      type: 'developer/message',
      seq: 12,
      time: t0 + 10,
      surfaceOp: 'append',
      data,
    }
    const drafts = runAdapter([
      line({ type: 'session', version: 4, id: 's', createdAt: t0 }),
      line(event),
    ])
    assert.equal(drafts.some((draft) => draft.data?.['stream'] === 'dsh-schema-projected'), false)
    const raw = drafts.find((draft) => draft.kind === 'raw')
    assert.equal(raw?.data?.['line'], line(event), '每个负例都必须仅因自己的 schema 变异而保留 raw')
    assert.equal(raw?.data?.['truncated'], undefined)
  }

  for (const envelope of [
    { futureEnvelopeField: true },
    { surfaceOp: { op: 'replace', startSeq: 2, endSeq: 4 } },
    { sourceEventSeqs: [] },
    { sourceEventSeqs: [12] },
    { sourceEventSeqs: [13] },
    { sourceEventSeqs: [8, 8] },
  ]) {
    const drafts = runAdapter([
      line({ type: 'session', version: 4, id: 's', createdAt: t0 }),
      line({
        type: 'developer/message',
        seq: 12,
        time: t0 + 10,
        surfaceOp: 'append',
        ...envelope,
        data: valid,
      }),
    ])
    assert.equal(drafts.some((draft) => draft.data?.['stream'] === 'dsh-schema-projected'), false)
    const raw = drafts.find((draft) => draft.kind === 'raw')
    assert.ok(typeof raw?.data?.['line'] === 'string')
    assert.equal(raw?.data?.['truncated'], undefined)
  }
})

test('dsh: developer/message 超长未知结构截断展示但保留 raw coverage', () => {
  const t0 = 1_700_000_000_000
  const event = {
    type: 'developer/message',
    seq: 12,
    time: t0 + 10,
    surfaceOp: 'append',
    data: {
      ...developerMessageData(),
      futurePayloadField: 'sensitive '.repeat(600),
    },
  }
  const drafts = runAdapter([
    line({ type: 'session', version: 4, id: 's', createdAt: t0 }),
    line(event),
  ])
  assert.equal(drafts.some((draft) => draft.data?.['stream'] === 'dsh-schema-projected'), false)
  const raw = drafts.find((draft) => draft.kind === 'raw')
  assert.equal(raw?.data?.['truncated'], true)
  assert.ok(Number(raw?.data?.['originalLength']) > 4000)
  assert.equal((raw?.data?.['line'] as string).length, 4000)
})

test('dsh: model / provider 从 request/header 补发，不改变会话状态', () => {
  const drafts = runAdapter(sampleLines())
  const starts = drafts.filter((d) => d.kind === 'session.start')
  assert.ok(starts.length >= 2, '应当补发一次带 model 的 session.start')
  assert.equal(starts[starts.length - 1]!.data?.['model'], 'deepseek-v4.1-flash')
  assert.equal(starts[starts.length - 1]!.data?.['provider'], 'opencode-go')
})

test('dsh: 审批通知不算用户发言（否则任务目标会被系统提示污染）', () => {
  const t0 = 1_700_000_000_000
  const lines = [
    line({ type: 'session', version: 4, id: 's', createdAt: t0 }),
    line({
      type: 'user/message',
      seq: 0,
      time: t0 + 5,
      data: { content: [{ type: 'text', text: 'The approval policy changed from "ask" to "never"' }], source: { kind: 'user-approval' } },
    }),
    line({
      type: 'user/message',
      seq: 1,
      time: t0 + 10,
      data: { content: [{ type: 'text', text: '我想要开发一个智能体' }], source: { kind: 'user' } },
    }),
  ]
  const drafts = runAdapter(lines)
  const users = drafts.filter((d) => d.kind === 'message.user')
  assert.equal(users.length, 1)
  assert.equal(users[0]!.data?.['text'], '我想要开发一个智能体')
})

test('extendIndex: 增量扩展的结果必须等于一次性全量构建', () => {
  const t0 = 1_700_000_000_000
  const lines: string[] = [line({ type: 'session', version: 4, id: 's', createdAt: t0 })]
  for (let i = 0; i < 40; i++) {
    lines.push(
      line({ type: 'turn/start', seq: i * 4, time: t0 + i * 1000, data: { turn: i + 1 } }),
      line({ type: 'tool/call', seq: i * 4 + 1, time: t0 + i * 1000 + 100, data: { callId: `c${i}`, name: 'bash', arguments: '{"command":"ls"}' } }),
      line({ type: 'tool/result', seq: i * 4 + 2, time: t0 + i * 1000 + 400, data: { message: { toolCallId: `c${i}`, content: [{ type: 'text', text: 'ok' }] } } }),
      line({ type: 'usage', seq: i * 4 + 3, time: t0 + i * 1000 + 500, data: {} }),
    )
  }
  const drafts = runAdapter(lines)
  // 用 recoder 语义补齐 seq/t：这里直接构造事件
  const events = drafts.map((d, i) => ({
    v: 1,
    seq: i,
    t: typeof d.t === 'number' ? d.t : i * 10,
    run: 's',
    session: 's',
    agent: 'lead',
    kind: d.kind,
    ...(d.call ? { call: d.call } : {}),
    data: d.data ?? {},
  }))
  const half = Math.floor(events.length / 2)
  const full = buildIndex(events)
  const incremental = extendIndex(buildIndex(events.slice(0, half)), events.slice(half))

  const a = seek(full, full.duration)
  const b = seek(incremental, incremental.duration)
  assert.equal(incremental.events.length, full.events.length)
  assert.deepEqual(
    { tools: incremental.derived.tools, kinds: incremental.derived.kinds },
    { tools: full.derived.tools, kinds: full.derived.kinds },
  )
  assert.equal(b.stats.events, a.stats.events)
  assert.equal(b.stats.toolCalls, a.stats.toolCalls)
  assert.equal(incremental.spans.length, full.spans.length)
  assert.equal(incremental.duration, full.duration)
  // 历史段也要能正确回溯（检查点由增量路径补充）
  const mid = seek(incremental, Math.floor(incremental.duration / 2))
  const midFull = seek(full, Math.floor(full.duration / 2))
  assert.equal(mid.stats.toolCalls, midFull.stats.toolCalls)
})
