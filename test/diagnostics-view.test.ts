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
    '已读取完整文件 · 原始记录 60 条（其中 9 条内容过长） · 跳过/原文保留行数未统计',
  )
  assert.match(elements.get('#diagnosticsBody')!.innerHTML, /原始记录保留在事件列表/)
  assert.match(elements.get('#diagnosticsBody')!.innerHTML, /前 4,000 字符/)
  assert.match(elements.get('#diagnosticsBody')!.innerHTML, /没有统计跳过了几行、又有几行按原文保留/)
  assert.doesNotMatch(elements.get('#diagnosticsBody')!.innerHTML, /没有单独记录的解析问题/)
})
