import { test } from 'node:test'
import assert from 'node:assert/strict'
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
