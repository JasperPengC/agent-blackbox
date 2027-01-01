import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../web/tooltip.js', import.meta.url), 'utf8')
  .replace(/^export /gm, '')

function loadTooltip() {
  const context = {
    window: { innerHeight: 900, innerWidth: 1280 },
    document: { createElement: () => ({}), body: { appendChild() {} } },
    setTimeout: () => 1,
    clearTimeout() {},
  }
  return runInNewContext(
    `${source}\n; ({ refreshTooltip, setState(target, element) { active = target; tipEl = element } })`,
    context,
  ) as {
    refreshTooltip(target: { dataset: { tip?: string }; getBoundingClientRect(): object }): void
    setState(target: unknown, element: unknown): void
  }
}

test('refreshTooltip updates a visible tooltip when its source label changes', () => {
  const api = loadTooltip()
  const target = {
    dataset: { tip: '主题：跟随宿主（当前深色）' },
    getBoundingClientRect: () => ({ top: 10, bottom: 30, left: 10, width: 24 }),
  }
  const tooltip = {
    hidden: false,
    textContent: target.dataset.tip,
    dataset: {} as Record<string, string>,
    style: {} as Record<string, string>,
    getBoundingClientRect: () => ({ height: 24, width: 180 }),
  }
  api.setState(target, tooltip)
  target.dataset.tip = '主题：跟随宿主（当前浅色）'

  api.refreshTooltip(target)

  assert.equal(tooltip.textContent, target.dataset.tip)
})
