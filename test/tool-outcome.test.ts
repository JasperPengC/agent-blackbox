import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { buildIndex, seek } from '../src/projector.ts'
import { buildStatsReport, makePaint, renderEvent, renderStats } from '../src/report.ts'
import type { Event } from '../src/schema.ts'

test('CLI: 已返回但成败未记录与成功/失败分开统计，并保留等待调用', () => {
  const events: Event[] = [
    { v: 1, seq: 0, t: 0, run: 'r', session: 's', agent: 'a', kind: 'tool.call', call: 'c', data: { tool: 'shell' } },
    { v: 1, seq: 1, t: 10, run: 'r', session: 's', agent: 'a', kind: 'tool.result', call: 'c', data: { output: 'a.ts' } },
    { v: 1, seq: 2, t: 20, run: 'r', session: 's', agent: 'a', kind: 'tool.call', call: 'pending', data: { tool: 'shell' } },
  ]
  const paint = makePaint(false)
  assert.match(renderEvent(events[1]!, paint), /已返回（成败未记录）/)
  assert.doesNotMatch(renderEvent(events[1]!, paint), /解析失败/)
  assert.doesNotMatch(renderEvent(events[1]!, paint), /成功|失败/)
  const report = buildStatsReport(buildIndex(events))
  assert.equal(report.totals.toolSuccesses, 0)
  assert.equal(report.totals.toolUnknowns, 1)
  assert.equal(report.tools[0]!.unknowns, 1)
  assert.match(renderStats(report, paint), /成功 0.*失败 0.*已返回但成败未记录 1.*等待返回 1/)
})

test('CLI: 孤立返回与未返回调用并存时，等待数只来自开放调用', () => {
  const events: Event[] = [
    { v: 1, seq: 0, t: 0, run: 'r', session: 's', agent: 'a', kind: 'tool.call', call: 'pending', data: { tool: 'shell' } },
    { v: 1, seq: 1, t: 10, run: 'r', session: 's', agent: 'a', kind: 'tool.result', call: 'orphan', data: { tool: 'shell', ok: true } },
  ]
  assert.match(renderStats(buildStatsReport(buildIndex(events)), makePaint(false)), /成功 1.*等待返回 1/)
})

test('浏览器成本对比: 未定价成本整行展示未知，已定价侧保持真实值', () => {
  const elements = new Map<string, { innerHTML: string; hidden: boolean; addEventListener: () => void }>()
  const select = (selector: string) => {
    if (!elements.has(selector)) elements.set(selector, { innerHTML: '', hidden: true, addEventListener() {} })
    return elements.get(selector)!
  }
  const source = readFileSync(new URL('../web/compare.js', import.meta.url), 'utf8')
    .replace(/^import .*$/gm, '')
    .replace(/\ninit\(\)\s*$/, '\n')
  const context = { document: { querySelector: select }, window: { addEventListener() {} }, initTheme() {}, initTooltips() {}, hydrateIcons() {} }
  runInNewContext(source + '\nstate.data = { currency: "USD", deltas: { cost: null }, left: {}, right: { cost: 1 } }; renderMetrics();', context)
  const html = select('#metricsBody').innerHTML
  assert.match(html, /估算成本/)
  assert.match(html, /未知/)
  assert.match(html, /\$1\.00/)
  assert.doesNotMatch(html, /\$0|d-up|d-down|%/)
})

test('浏览器工具瀑布: 未知结果保留返回文案并按工具类别着色', () => {
  const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
  const colorFunction = source.match(/function toolDisplayColor\([\s\S]*?\n\}/)![0]
  const rowFunction = source.match(/function wfRowHTML\([\s\S]*?\n\}/)![0]
  const summaryFunction = source.match(/function distinctToolSummary\([\s\S]*?\n\}/)![0]
  const outcomeLabel = source.match(/function toolOutcomeLabel\([\s\S]*?\n\}/)![0]
  const outcomeHelp = source.match(/function toolOutcomeHelp\([\s\S]*?\n\}/)![0]
  const context = { WF_ROW_H: 20, toolColor: () => '#123456', fmtT1: String, fmtDur: String, esc: String }
  const colors = [...runInNewContext(colorFunction + '\n[toolDisplayColor({ end: 10, ok: undefined, tool: "exec" }), toolDisplayColor({ end: 10, ok: false, tool: "exec" }), toolDisplayColor({ end: null, ok: undefined, tool: "exec" })]', context) as string[]]
  assert.deepEqual(colors, ['#123456', 'var(--bad)', 'var(--text-3)'])
  for (const [ok, end, label] of [[undefined, 10, '已返回'], [undefined, null, '等待返回'], [true, 10, '成功'], [false, 10, '失败']] as const) {
    const html = runInNewContext(outcomeLabel + '\n' + outcomeHelp + '\n' + summaryFunction + '\n' + rowFunction + '\nwfRowHTML(0, span, 100, 100)', { ...context, span: { tool: 'shell', summary: 'ls', start: 0, end, ok } }) as string
    assert.match(html, new RegExp(label))
    if (ok === undefined && end !== null) {
      assert.match(html, /style="color:#123456" role="img" aria-label="已返回，成败未记录" title="[^"]+">返回<\/span>/)
      assert.match(html, /class="wf-bar " style="width:[^"]+background:#123456/)
      assert.match(html, /没有可识别的成功\/失败标记/)
      assert.doesNotMatch(html, /\?/)
    }
    if (ok === false) assert.match(html, /class="wf-bar fail"/)
    if (ok === true) assert.match(html, /style="color:#123456" role="img" aria-label="成功">✓<\/span>/)
    if (ok === false) assert.match(html, /is-fail/)
    else assert.doesNotMatch(html, /is-fail/)
  }
  const duplicate = runInNewContext(outcomeLabel + '\n' + outcomeHelp + '\n' + summaryFunction + '\n' + rowFunction + '\nwfRowHTML(0, span, 100, 100)', {
    ...context, span: { tool: 'exec', summary: 'exec', start: 0, end: 10, ok: undefined },
  }) as string
  assert.equal((duplicate.match(/exec/g) ?? []).length, 2, 'tool name appears once in the tooltip and once in the row label')
  const visibleLabel = duplicate.match(/<div class="wf-label">([\s\S]*?)<\/div>/)![1]!
  assert.match(visibleLabel, /style="color:#123456" role="img" aria-label="已返回，成败未记录" title="[^"]+">返回<\/span>/)
  assert.match(duplicate, /exec · 已返回（成败未记录） · 返回记录已读到.*无法判断执行结果.*开始/)
})

test('工具类别色不复用失败红色', () => {
  const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
  for (const [theme, failureRed] of [['DARK', '#f87171'], ['LIGHT', '#ef4444']] as const) {
    const colors = source.match(new RegExp('const TOOL_COLORS_' + theme + ' = \\[(.*?)\\]'))?.[1]
    assert.ok(colors, theme + ' tool palette exists')
    assert.doesNotMatch(colors!, new RegExp(failureRed, 'i'), theme + ' tool colors must not look like explicit failures')
  }
})

test('浏览器事件列表: 返回记录可见，成败未记录不呈现为解析报错', () => {
  const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
  const summaryFunction = source.match(/function distinctToolSummary\([\s\S]*?\n\}/)![0]
  const lineFunction = source.match(/function eventLine\([\s\S]*?\n\}/)![0]
  const outcomeLabel = source.match(/function toolOutcomeLabel\([\s\S]*?\n\}/)![0]
  const outcomeHelp = source.match(/function toolOutcomeHelp\([\s\S]*?\n\}/)![0]
  const context = { esc: String, kindIcon: () => '?' }
  const call = runInNewContext(outcomeLabel + '\n' + outcomeHelp + '\n' + summaryFunction + '\n' + lineFunction + '\neventLine(event)', {
    ...context, event: { agent: 'codex', kind: 'tool.call', data: { tool: 'exec', summary: 'exec' } },
  }) as string
  assert.equal((call.match(/exec/g) ?? []).length, 1)
  const result = runInNewContext(outcomeLabel + '\n' + outcomeHelp + '\n' + summaryFunction + '\n' + lineFunction + '\neventLine(event)', {
    ...context, event: { agent: 'codex', kind: 'tool.result', data: { output: 'done' } },
  }) as string
  assert.match(result, /已返回（成败未记录）/)
  assert.match(result, /没有可识别的成功\/失败标记/)
  assert.doesNotMatch(result, /状态未知|解析失败/)
})

test('浏览器工具统计: 不把零个已确认成功当作主提示，解释状态未记录', () => {
  const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
  const render = source.match(/function renderKpis\([\s\S]*?\n\}/)![0]
  const outcomeLabel = source.match(/function toolOutcomeLabel\([\s\S]*?\n\}/)![0]
  const outcomeHelp = source.match(/function toolOutcomeHelp\([\s\S]*?\n\}/)![0]
  const outcomeCounts = source.match(/function toolOutcomeCounts\([\s\S]*?\n\}/)![0]
  const outcomeCountsTip = source.match(/function toolOutcomeCountsTip\([\s\S]*?\n\}/)![0]
  const result = { innerHTML: '' }
  const context = {
    state: { stats: {
      events: 1, toolCalls: 4, toolSuccesses: 1, toolFails: 1, toolUnknowns: 2, toolPending: 1,
      blockedMs: 0, tokens: { in: 0, out: 0, cached: 0 },
    }, agents: {} },
    meta: { kinds: [], duration: 0, usageCount: 0 },
    unchanged: () => false,
    revealMode: () => false,
    idleRatio: () => 0,
    fmtSpan: String,
    fmtT1: String,
    fmtDur: String,
    fmtTok: String,
    esc: String,
    $: () => result,
  }
  runInNewContext(outcomeLabel + '\n' + outcomeHelp + '\n' + outcomeCounts + '\n' + outcomeCountsTip + '\n' + render + '\nrenderKpis()', context)
  assert.match(result.innerHTML, /成功 1 · 失败 1 · 已返回 2 条\s+成败未记录 · 等待返回 1/)
  assert.match(result.innerHTML, /返回记录已读到，但日志没有可识别的成功\/失败标记/)
  assert.doesNotMatch(result.innerHTML, /不代表解析失败/)
})

test('浏览器工具 tooltip: 只有已返回但成败未记的项目显示结果说明', () => {
  const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
  const outcomeHelp = source.match(/function toolOutcomeHelp\([\s\S]*?\n\}/)![0]
  const spanHelp = source.match(/function toolSpanOutcomeHelp\([\s\S]*?\n\}/)![0]
  const outcomeCountsTip = source.match(/function toolOutcomeCountsTip\([\s\S]*?\n\}/)![0]
  const outcomeCounts = source.match(/function toolOutcomeCounts\([\s\S]*?\n\}/)![0]
  const values = runInNewContext(
    outcomeHelp + '\n' + spanHelp + '\n' + outcomeCounts + '\n' + outcomeCountsTip +
      '\nJSON.stringify({ pending: toolSpanOutcomeHelp({ end: null, ok: undefined }), unknown: toolSpanOutcomeHelp({ end: 20, ok: undefined }), knownTip: toolOutcomeCountsTip({ toolCalls: 2, toolSuccesses: 1, toolFails: 0, toolUnknowns: 0, toolPending: 1 }), unknownTip: toolOutcomeCountsTip({ toolCalls: 2, toolSuccesses: 0, toolFails: 0, toolUnknowns: 1, toolPending: 1 }) })',
    {},
  ) as string
  const result = JSON.parse(values) as { pending: string; unknown: string; knownTip: string; unknownTip: string }
  assert.equal(result.pending, '')
  assert.match(result.unknown, /返回记录已读到/)
  assert.doesNotMatch(result.knownTip, /返回记录已读到/)
  assert.match(result.unknownTip, /返回记录已读到/)
})

test('会话总览 tooltip: 已确认结果和等待返回不冒充成败未记录', () => {
  const source = readFileSync(new URL('../web/overview.js', import.meta.url), 'utf8')
  const summary = source.match(/function toolOutcomeSummary\([\s\S]*?\n\}/)![0]
  const title = source.match(/function toolOutcomeTitle\([\s\S]*?\n\}/)![0]
  const values = runInNewContext(
    summary + '\n' + title + '\nJSON.stringify([toolOutcomeTitle({ toolCalls: 2, toolSuccesses: 1, toolFails: 1, toolUnknowns: 0, toolPending: 0 }), toolOutcomeTitle({ toolCalls: 1, toolSuccesses: 0, toolFails: 0, toolUnknowns: 0, toolPending: 1 }), toolOutcomeTitle({ toolCalls: 2, toolSuccesses: 0, toolFails: 0, toolUnknowns: 1, toolPending: 1 })])',
    {},
  ) as string
  const [known, pending, unknown] = JSON.parse(values) as string[]
  assert.doesNotMatch(known!, /返回记录已读到/)
  assert.doesNotMatch(pending!, /返回记录已读到/)
  assert.match(unknown!, /返回记录已读到/)
})

test('浏览器工具统计: 没有可确认结果时省略容易误读的成功 0', () => {
  const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
  const outcomeLabel = source.match(/function toolOutcomeLabel\([\s\S]*?\n\}/)![0]
  const outcomeHelp = source.match(/function toolOutcomeHelp\([\s\S]*?\n\}/)![0]
  const outcomeCounts = source.match(/function toolOutcomeCounts\([\s\S]*?\n\}/)![0]
  const outcomeCountsTip = source.match(/function toolOutcomeCountsTip\([\s\S]*?\n\}/)![0]
  const render = source.match(/function renderKpis\([\s\S]*?\n\}/)![0]
  const result = { innerHTML: '' }
  const context = {
    state: { stats: { events: 1, toolCalls: 356, toolSuccesses: 0, toolFails: 0, toolUnknowns: 348, toolPending: 1, blockedMs: 0, tokens: { in: 0, out: 0, cached: 0 } }, agents: {} },
    meta: { kinds: [], duration: 0, usageCount: 0 }, unchanged: () => false, revealMode: () => false,
    idleRatio: () => 0, fmtSpan: String, fmtT1: String, fmtDur: String, fmtTok: String, esc: String, $: () => result,
  }
  runInNewContext(outcomeLabel + '\n' + outcomeHelp + '\n' + outcomeCounts + '\n' + outcomeCountsTip + '\n' + render + '\nrenderKpis()', context)
  assert.match(result.innerHTML, /已返回 348 条\s+成败未记录/)
  assert.match(result.innerHTML, /等待返回 1/)
  assert.doesNotMatch(result.innerHTML, /成功 0|状态未知|解析失败/)
})

test('Agent 卡片: 隐藏思考旁白、去掉重复工具摘要并清理 Markdown 标记', () => {
  const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
  const plainTextFunction = source.match(/function plainFeedText\([\s\S]*?\n\}/)![0]
  const summaryFunction = source.match(/function distinctToolSummary\([\s\S]*?\n\}/)![0]
  const feedFunction = source.match(/function feedOf\([\s\S]*?\n\}/)![0]
  const lastTextFunction = source.match(/function lastAgentText\([\s\S]*?\n\}/)![0]
  const feed = runInNewContext(
    plainTextFunction + '\n' + summaryFunction + '\n' + feedFunction + '\n' + lastTextFunction + '\nJSON.stringify({ feed: feedOf("agent", 10), output: lastAgentText("agent") })',
    {
      state: { recent: [
        { agent: 'agent', kind: 'think', data: { text: '**Polling 30**' } },
        { agent: 'agent', kind: 'tool.call', data: { tool: 'exec', summary: 'exec' } },
        { agent: 'agent', kind: 'tool.call', data: { tool: 'shell', summary: '**ls src**' } },
        { agent: 'agent', kind: 'message.agent', data: { text: '**Build passed**' } },
      ] },
      kindIcon: () => '',
      esc: String,
    },
  ) as string
  const result = JSON.parse(feed) as { feed: Array<[string, string]>; output: string }
  const html = result.feed.map(([, text]) => text).join(' ')
  assert.equal(result.output, 'Build passed')
  assert.doesNotMatch(html, /Polling 30/, '卡片不把思考旁白当状态展示')
  assert.doesNotMatch(html, /Build passed/, '最近输出只展示一次')
  assert.doesNotMatch(html, /\*\*/)
  assert.match(html, /shell · ls src/)
  assert.doesNotMatch(html, /exec/, '无有效摘要的重复 exec 行应省略')
})

test('浏览器显示会话解码器返回的具体错误', () => {
  const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
  const helper = source.match(/function throwMetaError\([\s\S]*?\n\}/)![0]
  assert.throws(() => runInNewContext(`${helper}\nthrowMetaError({ error: 'zstd input is invalid' })`), /会话解码失败：zstd input is invalid/)
  assert.doesNotThrow(() => runInNewContext(`${helper}\nthrowMetaError({ loading: true })`))
})

for (const ok of [true, false, undefined]) {
  test(`浏览器瀑布: 无新调用时跨越返回边界更新 ${String(ok)} 结果`, () => {
    const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
    const render = source.match(/function renderWaterfall\([\s\S]*?\n\}/)![0]
    const signatures = new Map<string, string>()
    const element = { innerHTML: '', textContent: '', scrollTop: 0, scrollHeight: 0 }
    const context = {
      dataReady: true, revealMode: () => true, currentT: 50, view: { from: 0, to: 1000 }, onlyFail: false, wfTool: null,
      spans: [{ call: 'c', tool: 'shell', summary: 'run', start: 0, end: 100, ok }],
      meta: { duration: 1000 }, intersects: () => true,
      unchanged: (key: string, value: string) => {
        if (signatures.get(key) === value) return true
        signatures.set(key, value)
        return false
      },
      renderLegend() {}, WF_LIMIT: 240, WF_ROW_H: 20, isFullWindow: () => true, fmtDur: String, $: () => element,
      wfBound: true, following: false, wfRows: [] as Array<{ end: number | null; ok?: boolean }>, paintWaterfallWindow() {},
    }
    runInNewContext(render + '\nrenderWaterfall()', context)
    assert.equal(context.wfRows[0]!.end, null)
    assert.equal(context.wfRows[0]!.ok, undefined)
    context.currentT = 200
    runInNewContext(render + '\nrenderWaterfall()', context)
    assert.equal(context.wfRows[0]!.end, 100)
    assert.equal(context.wfRows[0]!.ok, ok)
    context.currentT = 50
    runInNewContext(render + '\nrenderWaterfall()', context)
    assert.equal(context.wfRows[0]!.end, null)
  })
}

test('浏览器瀑布: onlyFail 在返回后显示失败，倒带后隐藏失败', () => {
  const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
  const render = source.match(/function renderWaterfall\([\s\S]*?\n\}/)![0]
  const signatures = new Map<string, string>()
  const element = { innerHTML: '', textContent: '', scrollTop: 0, scrollHeight: 0 }
  const context = {
    dataReady: true, revealMode: () => true, currentT: 50, view: { from: 0, to: 1000 }, onlyFail: true, wfTool: null,
    spans: [{ call: 'c', tool: 'shell', summary: 'run', start: 0, end: 100, ok: false }],
    meta: { duration: 1000 }, intersects: () => true,
    unchanged: (key: string, value: string) => {
      if (signatures.get(key) === value) return true
      signatures.set(key, value)
      return false
    },
    renderLegend() {}, WF_LIMIT: 240, WF_ROW_H: 20, isFullWindow: () => true, fmtDur: String, $: () => element, icon: () => '',
    wfBound: true, following: false, wfRows: [] as Array<{ end: number | null; ok?: boolean }>, paintWaterfallWindow() {},
  }
  runInNewContext(render + '\nrenderWaterfall()', context)
  assert.equal(context.wfRows.length, 0)
  context.currentT = 200
  runInNewContext(render + '\nrenderWaterfall()', context)
  assert.equal(context.wfRows.length, 1)
  assert.equal(context.wfRows[0]!.ok, false)
  context.currentT = 50
  runInNewContext(render + '\nrenderWaterfall()', context)
  assert.equal(context.wfRows.length, 0)
})

test('浏览器 KPI: 超过 2500 跨度时等待数仍来自完整前缀，倒带后也准确', () => {
  const rows: Array<{ kind: Event['kind']; call: string; data: Event['data'] }> = [
    { kind: 'tool.call', call: 'old-pending', data: { tool: 'shell' } },
  ]
  for (let i = 0; i < 2500; i++) rows.push(
    { kind: 'tool.call', call: `c${i}`, data: { tool: 'shell' } },
    { kind: 'tool.result', call: `c${i}`, data: { ok: true } },
  )
  const events: Event[] = rows.map((row, seq) => ({ v: 1, seq, t: seq, run: 'r', session: 's', agent: 'a', ...row }))
  const ix = buildIndex(events)
  const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
  const render = source.match(/function renderKpis\([\s\S]*?\n\}/)![0]
  const outcomeLabel = source.match(/function toolOutcomeLabel\([\s\S]*?\n\}/)![0]
  const outcomeHelp = source.match(/function toolOutcomeHelp\([\s\S]*?\n\}/)![0]
  const outcomeCounts = source.match(/function toolOutcomeCounts\([\s\S]*?\n\}/)![0]
  const outcomeCountsTip = source.match(/function toolOutcomeCountsTip\([\s\S]*?\n\}/)![0]
  const element = { innerHTML: '' }
  const context = {
    state: seek(ix, ix.duration), spans: ix.spans.slice(-2500), currentT: ix.duration,
    meta: { duration: ix.duration, checkpoints: ix.checkpoints.length }, revealMode: () => true, unchanged: () => false,
    idleRatio: () => null, fmtSpan: String, fmtT1: String, fmtDur: String, fmtTok: String, esc: String, $: () => element,
  }
  runInNewContext(outcomeLabel + '\n' + outcomeHelp + '\n' + outcomeCounts + '\n' + outcomeCountsTip + '\n' + render + '\nrenderKpis()', context)
  assert.match(element.innerHTML, /等待返回 1/)
  context.currentT = 0
  context.state = seek(ix, 0)
  runInNewContext(outcomeLabel + '\n' + outcomeHelp + '\n' + outcomeCounts + '\n' + outcomeCountsTip + '\n' + render + '\nrenderKpis()', context)
  assert.match(element.innerHTML, /等待返回 1/)
  assert.doesNotMatch(element.innerHTML, /成功 0/)
})
