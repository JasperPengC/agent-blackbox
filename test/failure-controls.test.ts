import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { createFailureNavigation } from '../web/failure-navigation.js'
import type { Event } from '../src/schema.ts'

const failure = (seq: number): Event => ({ v: 1, seq, t: 1000, run: 'r', session: 's', agent: 'a', kind: 'error', data: {} })

const deferred = () => {
  let resolve!: (value: any) => void
  let reject!: (error: Error) => void
  const promise = new Promise<any>((r, j) => { resolve = r; reject = j })
  return { promise, resolve, reject }
}

test('导航控制：同时间戳保留 seq，边界禁用，实时追加重新启用下一条', async () => {
  const paths: string[] = []
  const rows = [
    { count: 2, index: 0, event: failure(3) },
    { count: 2, index: 1, event: failure(4) },
  ]
  const nav = createFailureNavigation(async (path: string) => { paths.push(path); return rows.shift()! })
  nav.reset(2)
  assert.equal(nav.state.previous, false)
  await nav.navigate('first')
  assert.equal(nav.state.seq, 3)
  assert.equal(nav.state.next, true)
  await nav.navigate('next')
  assert.equal(nav.state.seq, 4)
  assert.equal(nav.state.next, false)
  assert.deepEqual(paths, ['api/failures?direction=first', 'api/failures?direction=next&seq=3'])
  nav.refresh(3)
  assert.equal(nav.state.next, true)
  assert.equal(nav.state.seq, 4)
})

test('导航控制：会话切换或手动 seek 后旧异步响应不能改写游标', async () => {
  const response = deferred()
  const nav = createFailureNavigation(() => response.promise)
  nav.reset(2)
  const pending = nav.navigate('first')
  assert.equal(nav.state.busy, true)
  nav.reset(0)
  response.resolve({ count: 2, index: 0, event: { seq: 3, t: 1000 } })
  assert.equal(await pending, null)
  assert.equal(nav.state.count, 0)
  assert.equal(nav.state.seq, null)
  assert.equal(nav.state.busy, false)
})

test('导航控制：手动定位使用投影 seq 与服务端前后边界，原生刷新清除旧序号', async () => {
  const paths: string[] = []
  const nav = createFailureNavigation(async (path: string) => {
    paths.push(path)
    return { count: 2, index: 0, event: failure(3) }
  })
  nav.reset(2)
  nav.context(5, { previous: true, next: false })
  assert.equal(nav.state.seq, 5)
  assert.equal(nav.state.next, false)
  await nav.navigate('previous')
  assert.deepEqual(paths, ['api/failures?direction=previous&seq=5'])
  nav.refresh(3, true)
  assert.equal(nav.state.seq, null)
  assert.equal(nav.state.previous, false)
  assert.equal(nav.state.next, true)
})

test('导航控制：空响应不循环，连续请求只允许当前响应落地', async () => {
  const response = deferred()
  let requests = 0
  const nav = createFailureNavigation(() => { requests++; return response.promise })
  nav.reset(1)
  const pending = nav.navigate('next')
  assert.equal(await nav.navigate('first'), null)
  assert.equal(requests, 1)
  response.resolve({ count: 0, index: null, event: null })
  assert.equal(await pending, null)
  assert.equal(nav.state.previous, false)
  assert.equal(nav.state.next, false)
})

test('导航控制：手动 seek 后旧请求的错误不覆盖新的定位', async () => {
  const response = deferred()
  const nav = createFailureNavigation(() => response.promise)
  nav.reset(2)
  const pending = nav.navigate('first')
  nav.context(5, { previous: true, next: false })
  response.reject(new Error('stale synthetic response'))
  assert.equal(await pending, null)
  assert.equal(nav.state.seq, 5)
})

function drawerHarness() {
  const elements = new Map<string, any>()
  const body = { focus() {} }
  const document = {
    activeElement: body as any,
    contains: (element: any) => element === body || [...elements.values()].includes(element),
    querySelectorAll: (selector: string) => selector === '[data-failure]'
      ? [...elements.values()].filter((element) => element.dataset.failure)
      : [],
  }
  const select = (selector: string) => {
    if (!elements.has(selector)) {
      const element: any = { hidden: false, dataset: {}, textContent: '', focus() { document.activeElement = element } }
      let disabled = false
      Object.defineProperty(element, 'disabled', {
        get: () => disabled,
        set(value: boolean) {
          disabled = value
          // 浏览器会让已获得焦点的按钮在被禁用时失焦。
          if (value && document.activeElement === element) document.activeElement = body
        },
      })
      elements.set(selector, element)
    }
    return elements.get(selector)!
  }
  select('#drawer').hidden = true
  select('#drawerBackdrop').hidden = true
  select('#btnFailureFirst').dataset.failure = 'first'
  select('#drawerFailureNext').dataset.failure = 'next'
  const rows = [4, 5, 14].map((seq, index) => ({ count: 3, index, event: failure(seq) }))
  const context: Record<string, any> = {
    document, $: select, dataGen: 0, seekSeq: 0, following: false, lastFocus: null, drawerData: null,
    meta: { failureCount: 3 }, setPlaying() {}, seek: async () => true, fmtT: String, fmtDur: String,
    showError(error: Error) { throw error },
  }
  context.failureNav = createFailureNavigation(async () => rows.shift()!, () => context.renderFailureNavigation())
  const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
  const drawerFunctions = source.slice(source.indexOf('function renderFailureNavigation()'), source.indexOf('// ── 事件绑定'))
  runInNewContext(drawerFunctions, context)
  context.failureNav.reset(3)
  return { context, document, select }
}

test('失败详情：入口被临时禁用失焦后，连续导航再关闭仍回到外部入口', async () => {
  const { context, document, select } = drawerHarness()
  const entry = select('#btnFailureFirst')
  entry.focus()
  await context.jumpFailure('first', entry)
  const next = select('#drawerFailureNext')
  next.focus()
  await context.jumpFailure('next', next)
  next.focus()
  await context.jumpFailure('next', next)
  select('#drawerClose').focus()
  context.closeDrawer()
  assert.equal(document.activeElement, entry)
})

test('普通事件详情：关闭抽屉仍恢复打开前的事件入口焦点', () => {
  const { context, document, select } = drawerHarness()
  const entry = select('#eventRow')
  entry.focus()
  context.openDrawer(failure(7))
  select('#drawerClose').focus()
  context.closeDrawer()
  assert.equal(document.activeElement, entry)
})
