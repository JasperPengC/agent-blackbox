import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../web/panel-layout.js', import.meta.url), 'utf8').replace(/^export /gm, '')
const { defaultPanelLayout, normalizePanelLayout } = runInNewContext(`${source}\n;({ defaultPanelLayout, normalizePanelLayout })`)

const plain = (value: unknown) => JSON.parse(JSON.stringify(value))

test('面板布局默认尺寸跟随视口档位', () => {
  assert.deepEqual(plain(defaultPanelLayout({ width: 1500, height: 900 })), { rail: 216, inspector: 372, railHeight: 216, transport: 148 })
  assert.deepEqual(plain(defaultPanelLayout({ width: 1000, height: 900 })), { rail: 160, inspector: 304, railHeight: 216, transport: 148 })
})

test('恢复的布局尺寸会限制在可用范围，避免窄面板或挤没时间线', () => {
  assert.deepEqual(
    plain(normalizePanelLayout({ rail: 900, inspector: 100, transport: 900 }, { width: 1500, height: 640 })),
    { rail: 320, inspector: 280, railHeight: 153.6, transport: 360 },
  )
  assert.deepEqual(
    plain(normalizePanelLayout({ rail: -1, inspector: Number.NaN, transport: 140 }, { width: 800, height: 320 })),
    { rail: 160, inspector: 304, railHeight: 140, transport: 112 },
  )
})

test('恢复和拖动左栏后会收缩右栏，为中间区保留至少 420px', () => {
  assert.deepEqual(
    plain(normalizePanelLayout({ rail: 320, inspector: 480, transport: 148 }, { width: 1121, height: 900 })),
    { rail: 320, inspector: 381, railHeight: 216, transport: 148 },
  )
  assert.deepEqual(
    plain(normalizePanelLayout({ rail: 320, inspector: 480, transport: 148 }, { width: 1200, height: 900 })),
    { rail: 320, inspector: 460, railHeight: 216, transport: 148 },
  )
  assert.deepEqual(
    plain(normalizePanelLayout({ rail: 320, inspector: 480, transport: 148 }, { width: 1120, height: 900 })),
    { rail: 320, inspector: 480, railHeight: 216, transport: 148 },
  )
})

test('三条分隔线保持可发现且有足够拖动命中区', () => {
  const styles = readFileSync(new URL('../web/style.css', import.meta.url), 'utf8')
  const idleGrip = styles.match(/\.panel-splitter::after\s*\{([^}]+)\}/)?.[1] ?? ''
  const sideHitArea = styles.match(/\.panel-splitter-rail,\s*\.panel-splitter-inspector\s*\{([^}]+)\}/)?.[1] ?? ''
  const bottomHitArea = styles.match(/\.panel-splitter-transport\s*\{([^}]+)\}/)?.[1] ?? ''

  assert.match(idleGrip, /opacity:\s*(?!0(?:\D|$))\.42/)
  const visibleGrip = styles.match(/\.panel-splitter::before\s*\{([^}]+)\}/)?.[1] ?? ''
  assert.match(visibleGrip, /background:\s*var\(--accent-dim\)/)
  assert.match(visibleGrip, /opacity:\s*\.9/)
  assert.match(sideHitArea, /width:\s*32px/)
  assert.match(bottomHitArea, /height:\s*32px/)
  assert.match(source, /拖动调整\$\{label\}/)
})

test('窄屏抽屉可调宽，窄屏顶部指标栏可调高', () => {
  const styles = readFileSync(new URL('../web/style.css', import.meta.url), 'utf8')
  const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')

  assert.match(source, /key: 'inspector'/)
  assert.match(styles, /body\.panel-open \.panel-splitter-inspector\s*\{\s*display:\s*block/)
  assert.match(source, /key: 'railHeight'/)
  assert.match(styles, /\.panel-splitter-rail-mobile/)
  assert.match(styles, /grid-template-rows:\s*var\(--rail-height\)\s+minmax\(0,\s*1fr\)/)
  assert.match(styles, /body\.rail-expanded \.panel-splitter-rail-mobile\s*\{\s*display:\s*none/)
  assert.match(styles, /body\.rail-expanded \.panel-splitter-inspector\s*\{\s*display:\s*none/)
  assert.match(styles, /body\.drawer-open \.panel-splitter\s*\{\s*display:\s*none;?\s*\}/)
  assert.match(app, /classList\??\.add\('drawer-open'\)/)
  assert.match(app, /classList\??\.remove\('drawer-open'\)/)
  assert.match(app, /e\.target\?\.closest\?\.\('\[role="separator"\]'\)/)
  assert.match(source, /event\.stopPropagation\(\)/)
})
