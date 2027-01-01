import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  retryActivityLabel,
  retryCoverageText,
  retryContextFields,
  retryMatchesQuery,
  retryRecordTitle,
  retryRecordSummary,
  retryStatusAt,
  retryStatusLabel,
  retryStateText,
  visibleRetryEvidence,
} from '../web/retry-view.js'
import type { RetryRecord, RetryResponse } from '../web/retry-view.js'

const record = (overrides: Partial<RetryRecord> = {}): RetryRecord => ({
  id: 'r-1', session: 'session-a', agent: 'agent-a', turn: 38, step: 5, retryId: 'retry-7', retry: 2, maxRetries: 5,
  provider: 'provider-a', delayMs: 1250, status: 'activity_observed', issues: [],
  scheduled: { seq: 10, t: 100, sourceSeq: 4, type: 'llm.retry' },
  started: { seq: 11, t: 110, sourceSeq: 5, type: 'llm.retry' },
  activity: { seq: 12, t: 120, sourceSeq: 6, type: 'llm.activity', activity: 'attempt' },
  ...overrides,
})

const response = (overrides: Partial<RetryResponse> = {}): RetryResponse => ({
  total: 1, records: [record()], coverage: 'full', loading: false, notice: '', ...overrides,
})

test('重试活动阶段把 attempt 与 message 分开，未知类型明确标未知', () => {
  assert.equal(retryActivityLabel('attempt'), '观察到后续 attempt')
  assert.equal(retryActivityLabel('message'), '观察到后续 message')
  assert.equal(retryActivityLabel('future-kind'), '后续活动类型未知')
})

test('诊断阶段使用观察事实措辞，未知阶段不作成功推断', () => {
  assert.equal(retryStatusLabel('scheduled'), '已调度，未观察到启动')
  assert.equal(retryStatusLabel('started'), '已启动，未观察到后续模型活动')
  assert.equal(retryStatusLabel('activity_observed'), '已观察到后续模型活动')
  assert.equal(retryStatusLabel('future-status'), '诊断阶段未知')
})

test('摘要对缺失字段显示未知，并且转义来自日志的 HTML', () => {
  const view = retryRecordSummary(record({
    retryId: '<img src=x onerror=alert(1)>', retry: undefined, maxRetries: undefined, provider: undefined,
    delayMs: undefined, failure: { message: '<script>unsafe</script>' },
  }))
  assert.equal(view.retryId, '&lt;img src=x onerror=alert(1)&gt;')
  assert.equal(view.retry, '未知次数')
  assert.equal(view.maxRetries, '未知上限')
  assert.equal(view.provider, '未知 provider')
  assert.equal(view.delay, '未知等待时间')
  assert.equal(view.failure, '&lt;script&gt;unsafe&lt;/script&gt;')
  assert.equal(view.agent, 'agent-a')
  assert.equal(retryRecordSummary(record({ delayMs: 497.675 })).delay, '497.7ms')
  assert.equal(retryRecordSummary(record({ delayMs: 1250 })).delay, '1250ms')
})

test('列表标题优先展示可扫读的次数和 provider，retryId 留给详情', () => {
  assert.equal(retryRecordTitle(record()), '第 2/5 次重试 · provider-a')
  assert.equal(retryRecordTitle(record({ retry: undefined, maxRetries: undefined, provider: undefined })), '重试次数未知 · 未知 provider')
  assert.equal(retryRecordTitle(record({ provider: '<b>unsafe</b>' })), '第 2/5 次重试 · &lt;b&gt;unsafe&lt;/b&gt;')
})

test('详情上下文逐项带字段名并转义日志内容', () => {
  assert.deepEqual(retryContextFields(record({ session: '<session>', turn: undefined })), [
    { label: '重试 ID', value: 'retry-7' },
    { label: '会话', value: '&lt;session&gt;' },
    { label: 'Agent', value: 'agent-a' },
    { label: 'Turn', value: '未知 turn' },
    { label: 'Step', value: '5' },
  ])
})

test('搜索命中次数、状态、provider、错误和会话上下文且遵守回放时刻', () => {
  const item = record({ policyKey: 'policy-a', mode: 'normal' })
  assert.equal(retryMatchesQuery(item, '第 2/5 次重试', 120), true)
  assert.equal(retryMatchesQuery(item, 'provider-a', 120), true)
  assert.equal(retryMatchesQuery(item, 'connection', 120), false)
  assert.equal(retryMatchesQuery(record({ failure: { message: 'connection reset' } }), 'connection reset', 120), true)
  assert.equal(retryMatchesQuery(item, 'session-a', 120), true)
  assert.equal(retryMatchesQuery(item, 'turn 38', 120), true)
  assert.equal(retryMatchesQuery(item, 'scheduled', 105), true)
  assert.equal(retryMatchesQuery(item, '已调度，未观察到启动', 105), true)
  assert.equal(retryMatchesQuery(item, '已观察到后续模型活动', 105), false)
})

test('回放时只保留截止时间之前的调度、启动和活动证据', () => {
  const visible = visibleRetryEvidence(record({
    scheduled: { seq: 10, t: 100, sourceSeq: 4, type: 'llm.retry' },
    started: { seq: 11, t: 200, sourceSeq: 5, type: 'llm.retry' },
    activity: { seq: 12, t: 300, sourceSeq: 6, type: 'llm.activity', activity: 'message' },
  }), 200)
  assert.deepEqual(visible, {
    scheduled: { seq: 10, t: 100, sourceSeq: 4, type: 'llm.retry' },
    started: { seq: 11, t: 200, sourceSeq: 5, type: 'llm.retry' },
    activity: undefined,
  })
  assert.equal(retryStatusAt(record({
    scheduled: { seq: 10, t: 100, sourceSeq: 4, type: 'llm.retry' },
    started: { seq: 11, t: 200, sourceSeq: 5, type: 'llm.retry' },
    activity: { seq: 12, t: 300, sourceSeq: 6, type: 'llm.activity', activity: 'message' },
  }), 200), 'started')
})

test('加载、请求错误、无证据与尾部范围各自给出准确提示', () => {
  assert.equal(retryStateText(response({ loading: true })), '正在读取重试证据…')
  assert.equal(retryStateText(response(), '读取重试证据失败'), '读取重试证据失败')
  assert.equal(retryStateText(response({ total: 0, records: [] })), '当前已捕获记录中没有 DSH 重试证据')
  assert.equal(retryStateText(response(), undefined, true), '没有匹配的重试记录')
  assert.equal(retryCoverageText(response({ coverage: 'tail', notice: '只读取尾部' })), '范围受限：只读取尾部')
  assert.equal(retryCoverageText(response({ coverage: 'full', notice: '索引仍在刷新' })), '索引仍在刷新')
})
