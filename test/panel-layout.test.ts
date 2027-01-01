import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../web/panel-layout.js', import.meta.url), 'utf8').replace(/^export /gm, '')
const { defaultPanelLayout, normalizePanelLayout } = runInNewContext(`${source}\n;({ defaultPanelLayout, normalizePanelLayout })`)

const plain = (value: unknown) => JSON.parse(JSON.stringify(value))

test('面板布局默认尺寸跟随视口档位', () => {
  assert.deepEqual(plain(defaultPanelLayout({ width: 1500, height: 900 })), { rail: 216, inspector: 372, transport: 148 })
  assert.deepEqual(plain(defaultPanelLayout({ width: 1000, height: 900 })), { rail: 160, inspector: 304, transport: 148 })
})

test('恢复的布局尺寸会限制在可用范围，避免窄面板或挤没时间线', () => {
  assert.deepEqual(
    plain(normalizePanelLayout({ rail: 900, inspector: 100, transport: 900 }, { width: 1500, height: 640 })),
    { rail: 320, inspector: 280, transport: 360 },
  )
  assert.deepEqual(
    plain(normalizePanelLayout({ rail: -1, inspector: Number.NaN, transport: 140 }, { width: 800, height: 320 })),
    { rail: 160, inspector: 304, transport: 112 },
  )
})
