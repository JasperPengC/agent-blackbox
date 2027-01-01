import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

test('浏览器诊断: 截短数明确属于原始记录，未统计行数不说成没有错误', () => {
  const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
  const render = source.match(/function renderDiagnostics\([\s\S]*?\n\}/)![0]
  const elements = new Map<string, Record<string, any>>([
    ['#diagnostics', { hidden: true, open: true, classList: { toggle() {} } }],
    ['#diagnosticsSummary', { textContent: '' }],
    ['#diagnosticsBody', { innerHTML: '' }],
  ])
  const $ = (selector: string) => elements.get(selector)!
  runInNewContext(render + '\nrenderDiagnostics()', {
    $,
    esc: String,
    meta: {
      coverage: 'full',
      partial: false,
      diagnostics: { skippedLines: null, salvagedLines: null, rawEvents: 60, truncatedEvents: 9, issues: [] },
    },
  })
  assert.equal(
    elements.get('#diagnosticsSummary')!.textContent,
    '读取范围：完整文件 · 原始事件：60 条（截短 9 条） · 行统计：未提供',
  )
  assert.match(elements.get('#diagnosticsBody')!.innerHTML, /<dt>原始事件<\/dt><dd>见事件列表<\/dd>/)
  assert.match(elements.get('#diagnosticsBody')!.innerHTML, /<dt>单条显示上限<\/dt><dd>4,000 字符<\/dd>/)
  assert.match(elements.get('#diagnosticsBody')!.innerHTML, /<dt>逐行统计<\/dt><dd>未提供<\/dd>/)
  assert.doesNotMatch(elements.get('#diagnosticsBody')!.innerHTML, /这个来源没有统计/)
})
