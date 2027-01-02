import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

test('浏览器诊断: 截短数明确属于原始记录，未统计行数不说成没有错误', () => {
  const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
  const render = source.match(/function renderDiagnostics\([\s\S]*?\n\}/)![0]
  const classes = new Set<string>()
  const elements = new Map<string, Record<string, any>>([
    ['#diagnostics', { hidden: true, open: true, classList: { toggle(name: string, on: boolean) { if (on) classes.add(name); else classes.delete(name) } } }],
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
    '读取范围：完整文件 · 原始事件：60 条 · 超长记录：9 条（仅显示前 4,000 字符） · 解析行统计：未提供',
  )
  assert.match(elements.get('#diagnosticsBody')!.innerHTML, /<dt>原始事件<\/dt><dd>见事件列表<\/dd>/)
  assert.match(elements.get('#diagnosticsBody')!.innerHTML, /<dt>超长记录<\/dt><dd>9 条；每条仅显示前 4,000 字符<\/dd>/)
  assert.match(elements.get('#diagnosticsBody')!.innerHTML, /<dt>解析行统计<\/dt><dd>来源未提供<\/dd>/)
  assert.doesNotMatch(elements.get('#diagnosticsBody')!.innerHTML, /这个来源没有统计/)
  assert.equal(classes.has('has-issues'), false, '仅有截短和不可用行统计时保持信息色')

  runInNewContext(render + '\nrenderDiagnostics()', {
    $,
    esc: String,
    meta: { coverage: 'full', diagnostics: { skippedLines: 2, salvagedLines: 0, rawEvents: 0, truncatedEvents: 0, issues: [] } },
  })
  assert.equal(classes.has('has-issues'), true, '确有跳过行时保留警告色')
})
