import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const style = readFileSync(new URL('../web/style.css', import.meta.url), 'utf8')
const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')

function block(selector: string): string {
  const start = style.indexOf(`${selector} {`)
  assert.ok(start >= 0, `missing theme block ${selector}`)
  const end = style.indexOf('\n}', start)
  assert.ok(end > start, `unterminated theme block ${selector}`)
  return style.slice(start, end)
}

function variable(css: string, name: string): string {
  const value = css.match(new RegExp(`(?:^|\\n)\\s*${name}:\\s*([^;]+);`))?.[1]
  assert.ok(value, `missing ${name}`)
  return value.trim()
}

function canvasContext(onFill: (color: string, alpha: number, y: number) => void) {
  const context: Record<string, any> = {
    globalAlpha: 1,
    setTransform() {}, clearRect() {}, save() {}, beginPath() {}, rect() {}, clip() {}, restore() {},
    moveTo() {}, lineTo() {}, stroke() {}, setLineDash() {}, roundRect() {}, fill() {}, fillText() {},
    measureText: () => ({ width: 1 }),
    fillRect(_x: number, y: number) { onFill(String(this.fillStyle), this.globalAlpha, y) },
  }
  return context
}

test('Canvas 时间轴: 工具颜色表示类别，失败颜色表示结果，未知结果不伪装成功', () => {
  const refresh = app.match(/function refreshPalette\([\s\S]*?\n\}/)![0]
  const draw = app.match(/function buildTimelineStatic\([\s\S]*?\n\}/)![0]
  assert.doesNotMatch(refresh, /unknown:/)
  assert.match(draw, /s\.ok === false \? CV\.fail : toolColor\(s\.tool\)/)

  for (const selector of [':root', ":root[data-theme='light']"]) {
    const css = block(selector)
    assert.doesNotMatch(css, /--cv-unknown:/, '不再为未知结果统一涂灰')

    const palette = runInNewContext(refresh + '\nrefreshPalette(); CV', {
      document: { documentElement: {} },
      getComputedStyle: () => ({ getPropertyValue: (name: string) => variable(css, name) }),
    }) as Record<string, string>

    const fills: Array<[string, number, number]> = []
    const ctx = canvasContext((color, alpha, y) => fills.push([color, alpha, y]))
    runInNewContext(draw + '\nbuildTimelineStatic(100, 80)', {
      window: { devicePixelRatio: 1 },
      tlCache: { width: 0, height: 0 },
      tlCacheCtx: ctx,
      CV: { ...palette, band: 'band', text: 'pending', fail: 'fail', gapBg: 'gap', gapEdge: 'edge', gapLabelBg: 'label-bg', gapLabel: 'label', grid: 'grid' },
      meta: { agents: [], blockedSpans: [] },
      spans: [
        { start: 10, end: 20, ok: undefined, tool: 'exec' },
        { start: 25, end: 30, ok: true, tool: 'exec' },
        { start: 35, end: 40, ok: false, tool: 'exec' },
      ],
      windowEvents: [],
      view: { from: 0, to: 100 },
      xOf: (time: number) => time,
      intersects: () => true,
      toolColor: () => 'tool',
      fmtDur: String,
      fmtSpan: String,
    })
    assert.ok(fills.some(([color, alpha, y]) => color === 'tool' && alpha === 0.5 && y === 6), '未知结果应使用工具类别色')
    assert.ok(fills.some(([color, alpha, y]) => color === 'fail' && alpha === 0.5 && y === 6), '明确失败仍应使用失败色')
  }
})
