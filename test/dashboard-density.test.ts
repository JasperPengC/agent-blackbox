import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')

function actualFunction(name: string, next: string): string {
  const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, 'm'))
  const relativeEnd = source.slice(start + 1).search(new RegExp(`^(?:async )?function ${next}\\(`, 'm'))
  const end = relativeEnd < 0 ? -1 : start + 1 + relativeEnd
  assert.ok(start >= 0 && end > start, `找不到实际的 ${name} 函数`)
  return source.slice(start, end)
}

const densitySource = [
  actualFunction('refreshStatic', 'seek'),
  actualFunction('renderStageFeed', 'applyDensity'),
  actualFunction('applyDensity', 'renderAgents'),
].join('\n')

function classes() {
  const values = new Set<string>()
  return {
    contains: (name: string) => values.has(name),
    toggle(name: string, force: boolean) {
      if (force) values.add(name)
      else values.delete(name)
      return force
    },
  }
}

function element(hidden = false) {
  return { hidden, classList: classes(), innerHTML: '', textContent: '', onclick: null }
}

type Snapshot = { agents: Array<{ id: string }>; spans: Array<{ start: number; end: number }> }

function dashboard(initial: Snapshot) {
  const nodes = new Map([
    ['#agents', element()],
    ['.wf-pane', element()],
    ['#stageFeedPane', element(true)],
    ['#stageFeed', element()],
    ['#stageFeedSub', element()],
  ])
  const body = { classList: classes() }
  const marked = new Set<string>()
  let next = initial
  let agentRenders = 0
  const context = {
    dataGen: 0, staticReq: 0, seekSeq: 0,
    meta: { agents: initial.agents, kinds: [] }, spans: initial.spans, series: [],
    drawerData: null,
    windowEvents: [{ t: 100, seq: 1, agent: 'agent', kind: 'message.agent', data: { text: '已有真实事件' } }],
    $: (selector: string) => nodes.get(selector),
    document: { body, querySelector: (selector: string) => nodes.get(selector) },
    api: async (path: string) => {
      if (path === 'api/meta') return { agents: next.agents, kinds: [] }
      if (path.startsWith('api/spans?')) return { spans: next.spans }
      if (path.startsWith('api/series?')) return { buckets: [] }
      throw new Error(`意外的 API 请求：${path}`)
    },
    failureNav: { refresh() {} },
    closeDrawer() {}, rebuildActivityTimes() {},
    mark: (...kinds: string[]) => { for (const kind of kinds) marked.add(kind) },
    fmtT: (t: number) => String(t),
    esc: (value: unknown) => String(value),
    icon: () => '', kindIcon: () => '',
    eventLine: (event: { data: { text: string } }) => event.data.text,
  }
  const api = runInNewContext(`${densitySource}\n; ({ refreshStatic, applyDensity, renderStageFeed })`, context)
  api.applyDensity()
  api.renderStageFeed()

  return {
    body, marked,
    waterfall: nodes.get('.wf-pane')!,
    agents: nodes.get('#agents')!,
    stageFeedPane: nodes.get('#stageFeedPane')!,
    stageFeed: nodes.get('#stageFeed')!,
    get agentRenders() { return agentRenders },
    async refresh(snapshot: Snapshot) {
      next = snapshot
      const refreshed = await api.refreshStatic()
      // 与真实页面的 mark/rAF 一样，数据赋值完成后执行排队的 renderer。
      if (marked.has('stagefeed')) api.renderStageFeed()
      if (marked.has('agents')) agentRenders++
      return refreshed
    },
  }
}

const oneAgent = [{ id: 'agent' }]
const twoAgents = [{ id: 'agent' }, { id: 'worker' }]
const toolSpan = [{ start: 100, end: 200 }]

test('完整索引或后续工具到达时，恢复瀑布并收起空会话事件流', async () => {
  const d = dashboard({ agents: oneAgent, spans: [] })
  assert.equal(d.waterfall.hidden, true)
  assert.equal(d.body.classList.contains('no-span'), true)
  assert.equal(d.stageFeedPane.hidden, false)
  assert.match(d.stageFeed.innerHTML, /已有真实事件/)
  assert.equal(d.agents.classList.contains('single'), true)

  assert.equal(await d.refresh({ agents: twoAgents, spans: toolSpan }), true)

  assert.equal(d.waterfall.hidden, false, '新工具到达后必须解除瀑布的 hidden')
  assert.equal(d.body.classList.contains('no-span'), false)
  assert.equal(d.stageFeedPane.hidden, true, '瀑布恢复后应收起替代事件流')
  assert.equal(d.agents.classList.contains('single'), false)
  assert.ok(d.marked.has('stagefeed'), '必须调度事件流 renderer 以同步可见状态')
  assert.equal(d.agentRenders, 1, '完整索引中的 agent 和执行流需要重绘')
})

test('刷新为空工具集合时，收起瀑布并恢复最近事件和单 agent 布局', async () => {
  const d = dashboard({ agents: twoAgents, spans: toolSpan })
  assert.equal(d.waterfall.hidden, false)
  assert.equal(d.stageFeedPane.hidden, true)
  assert.equal(d.agents.classList.contains('single'), false)

  assert.equal(await d.refresh({ agents: oneAgent, spans: [] }), true)

  assert.equal(d.waterfall.hidden, true, '没有工具时不应残留空瀑布面板')
  assert.equal(d.body.classList.contains('no-span'), true)
  assert.equal(d.stageFeedPane.hidden, false)
  assert.match(d.stageFeed.innerHTML, /已有真实事件/)
  assert.equal(d.agents.classList.contains('single'), true)
  assert.ok(d.marked.has('stagefeed'))
  assert.equal(d.agentRenders, 1)
})

test('工具数量相同但 agent 数变化时，也刷新执行流和单 agent 布局', async () => {
  const d = dashboard({ agents: oneAgent, spans: toolSpan })

  await d.refresh({ agents: twoAgents, spans: toolSpan })

  assert.equal(d.agents.classList.contains('single'), false, '布局不能仅在工具数量变化时更新')
  assert.equal(d.waterfall.hidden, false)
  assert.equal(d.body.classList.contains('no-span'), false)
  assert.equal(d.agentRenders, 1)
})
