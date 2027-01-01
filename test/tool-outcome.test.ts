import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { buildIndex, seek } from '../src/projector.ts'
import { buildStatsReport, makePaint, renderEvent, renderStats } from '../src/report.ts'
import type { Event } from '../src/schema.ts'

test('CLI: 未知工具返回显示未知，统计列出明确成功与未知并保留等待调用', () => {
  const events: Event[] = [
    { v: 1, seq: 0, t: 0, run: 'r', session: 's', agent: 'a', kind: 'tool.call', call: 'c', data: { tool: 'shell' } },
    { v: 1, seq: 1, t: 10, run: 'r', session: 's', agent: 'a', kind: 'tool.result', call: 'c', data: { output: 'a.ts' } },
    { v: 1, seq: 2, t: 20, run: 'r', session: 's', agent: 'a', kind: 'tool.call', call: 'pending', data: { tool: 'shell' } },
  ]
  const paint = makePaint(false)
  assert.match(renderEvent(events[1]!, paint), /未知/)
  assert.doesNotMatch(renderEvent(events[1]!, paint), /成功|失败/)
  const report = buildStatsReport(buildIndex(events))
  assert.equal(report.totals.toolSuccesses, 0)
  assert.equal(report.totals.toolUnknowns, 1)
  assert.equal(report.tools[0]!.unknowns, 1)
  assert.match(renderStats(report, paint), /成功 0.*失败 0.*未知 1.*等待 1/)
})

test('CLI: 孤立返回与未返回调用并存时，等待数只来自开放调用', () => {
  const events: Event[] = [
    { v: 1, seq: 0, t: 0, run: 'r', session: 's', agent: 'a', kind: 'tool.call', call: 'pending', data: { tool: 'shell' } },
    { v: 1, seq: 1, t: 10, run: 'r', session: 's', agent: 'a', kind: 'tool.result', call: 'orphan', data: { tool: 'shell', ok: true } },
  ]
  assert.match(renderStats(buildStatsReport(buildIndex(events)), makePaint(false)), /成功 1.*等待 1/)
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

test('浏览器工具瀑布: 未知状态用中性色，等待和失败保持各自状态', () => {
  const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
  const rowFunction = source.match(/function wfRowHTML\([\s\S]*?\n\}/)![0]
  const summaryFunction = source.match(/function distinctToolSummary\([\s\S]*?\n\}/)![0]
  const context = { WF_ROW_H: 20, toolColor: () => '#123456', fmtT1: String, fmtDur: String, esc: String }
  for (const [ok, end, label] of [[undefined, 10, '状态未知'], [undefined, null, '等待结果'], [true, 10, '成功'], [false, 10, '失败']] as const) {
    const html = runInNewContext(summaryFunction + '\n' + rowFunction + '\nwfRowHTML(0, span, 100, 100)', { ...context, span: { tool: 'shell', summary: 'ls', start: 0, end, ok } }) as string
    assert.match(html, new RegExp(label))
    if (ok === undefined && end !== null) assert.match(html, /style="color:var\(--text-3\)" role="img" aria-label="状态未知">\?<\/span>/)
    if (ok === false) assert.match(html, /class="wf-bar fail"/)
    if (ok === true) assert.match(html, /style="color:#123456" role="img" aria-label="成功">✓<\/span>/)
    if (ok === false) assert.match(html, /is-fail/)
    else assert.doesNotMatch(html, /is-fail/)
  }
  const duplicate = runInNewContext(summaryFunction + '\n' + rowFunction + '\nwfRowHTML(0, span, 100, 100)', {
    ...context, span: { tool: 'exec', summary: 'exec', start: 0, end: 10, ok: undefined },
  }) as string
  assert.equal((duplicate.match(/exec/g) ?? []).length, 2, 'tool name appears once in the tooltip and once in the row label')
  const visibleLabel = duplicate.match(/<div class="wf-label">([\s\S]*?)<\/div>/)![1]!
  assert.match(visibleLabel, /aria-label="状态未知">\?<\/span>/)
  assert.doesNotMatch(visibleLabel.replace(/<[^>]*>/g, ''), /状态未知/)
  assert.match(duplicate, /exec · 状态未知 · 开始/)
})

test('浏览器事件列表: 工具名不重复显示为摘要，未知状态用简短文案', () => {
  const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
  const summaryFunction = source.match(/function distinctToolSummary\([\s\S]*?\n\}/)![0]
  const lineFunction = source.match(/function eventLine\([\s\S]*?\n\}/)![0]
  const context = { esc: String, kindIcon: () => '?' }
  const call = runInNewContext(summaryFunction + '\n' + lineFunction + '\neventLine(event)', {
    ...context, event: { agent: 'codex', kind: 'tool.call', data: { tool: 'exec', summary: 'exec' } },
  }) as string
  assert.equal((call.match(/exec/g) ?? []).length, 1)
  const result = runInNewContext(summaryFunction + '\n' + lineFunction + '\neventLine(event)', {
    ...context, event: { agent: 'codex', kind: 'tool.result', data: { output: 'done' } },
  }) as string
  assert.match(result, /状态未知/)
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
  const element = { innerHTML: '' }
  const context = {
    state: seek(ix, ix.duration), spans: ix.spans.slice(-2500), currentT: ix.duration,
    meta: { duration: ix.duration, checkpoints: ix.checkpoints.length }, revealMode: () => true, unchanged: () => false,
    idleRatio: () => null, fmtSpan: String, fmtT1: String, fmtDur: String, fmtTok: String, esc: String, $: () => element,
  }
  runInNewContext(render + '\nrenderKpis()', context)
  assert.match(element.innerHTML, /等待 1/)
  context.currentT = 0
  context.state = seek(ix, 0)
  runInNewContext(render + '\nrenderKpis()', context)
  assert.match(element.innerHTML, /成功 0.*等待 1/)
})
