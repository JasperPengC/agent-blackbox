import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { zstdCompressSync } from 'node:zlib'
import { createRouter } from '../src/server.ts'
import { createFailureNavigation } from '../web/failure-navigation.js'
import type { Event } from '../src/schema.ts'

const root = mkdtempSync(join(tmpdir(), 'bb-live-projection-'))
process.env['BLACKBOX_NO_WORKER'] = '1'
process.env['DSH_SESSIONS_DIR'] = join(root, 'dsh')
process.env['CLAUDE_PROJECTS_DIR'] = join(root, 'claude')
process.env['CODEX_SESSIONS_DIR'] = join(root, 'codex')
process.env['BLACKBOX_EVENT_CACHE'] = join(root, 'events')
process.env['BLACKBOX_SNAPSHOT_CACHE'] = join(root, 'snapshots')
after(() => rmSync(root, { recursive: true, force: true }))

const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
const appFunctions = ['refreshStatic', 'seek', 'liveTick', 'openDrawer', 'closeDrawer']
  .map((name) => source.match(new RegExp(`(?:async )?function ${name}\\([\\s\\S]*?\\n\\}`))![0]).join('\n')
const row = (seq: number, kind: Event['kind'], data: Event['data'] = {}, call = 'old', t = 1000): Event =>
  ({ v: 1, seq, t, run: 'r', session: 's', agent: 'a', kind, call, data })
const encode = (events: Event[]) => events.map((event) => JSON.stringify(event)).join('\n') + '\n'
const frame = (event: unknown) => zstdCompressSync(Buffer.from(JSON.stringify(event) + '\n'))
const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((r) => { resolve = r })
  return { promise, resolve }
}

async function withApp(file: string, run: (context: Record<string, any>, select: (selector: string) => any) => Promise<void>) {
  const router = createRouter({ file, follow: true })
  const server = createServer(router.handle)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  const api = async (path: string) => {
    const response = await fetch(`http://127.0.0.1:${address.port}/${path}`, { signal: AbortSignal.timeout(3000) })
    const result = await response.json()
    assert.equal(response.status, 200, JSON.stringify({ path, result }))
    return result
  }
  try {
    const meta = await api('api/meta')
    const currentT = 1000
    const initial = await api(`api/state?t=${currentT}`)
    const elements = new Map<string, any>()
    const document: any = { activeElement: null, contains: () => true }
    const select = (selector: string) => {
      if (!elements.has(selector)) elements.set(selector, {
        hidden: true, textContent: '', focus() { document.activeElement = this },
      })
      return elements.get(selector)!
    }
    const context: Record<string, any> = {
      api, document, $: select, meta, state: initial.state, attr: initial.attribution,
      spans: (await api('api/spans?limit=2500')).spans,
      series: (await api('api/series?buckets=140')).buckets,
      currentT, following: false, playing: false, focusMode: false,
      dataGen: 0, staticReq: 0, seekSeq: 0, lastSeekAt: 0, drawerData: null, lastFocus: null,
      clamp: (value: number, min: number, max: number) => Math.min(max, Math.max(min, value)),
      performance, ensureVisible() {}, rebuildActivityTimes() {}, applyDensity() {}, mark() {}, scheduleWindowEvents() {},
      fmtT: String, fmtDur: String,
    }
    context.failureNav = createFailureNavigation(api)
    context.failureNav.reset(meta.failureCount)
    context.failureNav.context(initial.state.seq, initial.failurePosition)
    runInNewContext(appFunctions, context)
    await run(context, select)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

for (const playing of [false, true]) {
  test(`实时投影：following=false、playing=${playing} 时同时间追加更新当前状态并保留播放头`, async () => {
    const file = join(root, `paused-${playing}.ndjson`)
    writeFileSync(file, encode([row(0, 'tool.call', { tool: 'shell' }), row(1, 'tool.result', { ok: true })]))
    await withApp(file, async (context) => {
      context.playing = playing
      appendFileSync(file, encode([
        row(2, 'tool.call', { tool: 'shell' }, 'new'), row(3, 'tool.result', { ok: false }, 'new'),
      ]))
      await context.liveTick()
      assert.equal(context.meta.eventCount, 4)
      assert.deepEqual([
        context.state.stats.events, context.state.stats.toolCalls,
        context.state.stats.toolSuccesses, context.state.stats.toolFails,
      ], [4, 2, 1, 1])
      assert.equal(context.currentT, 1000)
      assert.equal(context.playing, playing)
      assert.equal(context.following, false)
    })
  })
}

test('实时投影：暂停追加保留已选失败 seq、详情和导航位置', async () => {
  const file = join(root, 'selected.ndjson')
  writeFileSync(file, encode([
    row(0, 'tool.call', { tool: 'shell' }), row(1, 'tool.result', { ok: false }), row(2, 'error'),
  ]))
  await withApp(file, async (context, select) => {
    const event = await context.failureNav.navigate('first')
    context.openDrawer(event)
    const detail = select('#drawerBody').textContent
    appendFileSync(file, encode([
      row(3, 'tool.call', { tool: 'shell' }, 'new'), row(4, 'tool.result', { ok: false }, 'new'),
    ]))
    await context.liveTick()
    assert.equal(context.state.stats.events, 5)
    assert.equal(context.state.stats.toolFails, 2)
    assert.equal(context.failureNav.state.seq, 1)
    assert.equal(context.failureNav.state.index, 0)
    assert.equal(context.failureNav.state.count, 3)
    assert.equal(context.failureNav.state.next, true)
    assert.equal(context.drawerData.seq, 1)
    assert.equal(select('#drawerBody').textContent, detail)
    assert.equal(select('#drawer').hidden, false)
    assert.equal(context.currentT, 1000)
    assert.equal(context.playing, false)
    assert.equal(context.following, false)
  })
})

test('实时投影：刷新前的异步 seek 响应不能覆盖追加后的当前投影', async () => {
  const file = join(root, 'stale-state.ndjson')
  writeFileSync(file, encode([row(0, 'tool.call', { tool: 'shell' }), row(1, 'tool.result', { ok: true })]))
  await withApp(file, async (context) => {
    const arrived = deferred()
    const release = deferred()
    const api = context.api
    let hold = true
    context.api = async (path: string) => {
      const result = await api(path)
      if (path.startsWith('api/state') && hold) {
        hold = false
        arrived.resolve()
        await release.promise
      }
      return result
    }
    const stale = context.seek(1000)
    await arrived.promise
    appendFileSync(file, encode([row(2, 'tool.call', { tool: 'shell' }, 'new'), row(3, 'tool.result', { ok: false }, 'new')]))
    await context.liveTick()
    release.resolve()
    assert.equal(await stale, false)
    assert.equal(context.state.stats.events, 4)
    assert.equal(context.state.stats.toolFails, 1)
  })
})

test('实时投影：同时间原生重建更新当前投影，并清除旧失败序号和详情', async () => {
  const dir = join(root, 'dsh', '--synthetic--', 'session-native')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'session.v4.jsonl.zstd')
  writeFileSync(file, Buffer.concat([
    frame({ type: 'session', version: 4, id: 'native', createdAt: 1_000_000 }),
    frame({ type: 'tool/call', time: 1_001_000, data: { callId: 'old', name: 'bash' } }),
    frame({ type: 'tool/result', time: 1_001_000, data: { message: { toolCallId: 'old', isError: true, content: 'first' } } }),
  ]))
  await withApp(file, async (context, select) => {
    const event = await context.failureNav.navigate('first')
    context.openDrawer(event)
    const before = context.state.stats.events
    appendFileSync(file, Buffer.concat([
      frame({ type: 'tool/call', time: 1_001_000, data: { callId: 'new', name: 'bash' } }),
      frame({ type: 'tool/result', time: 1_001_000, data: { message: { toolCallId: 'new', isError: true, content: 'second' } } }),
    ]))
    await context.liveTick()
    assert.equal(context.state.stats.events, before + 2)
    assert.equal(context.state.stats.toolCalls, 2)
    assert.equal(context.state.stats.toolFails, 2)
    assert.equal(context.meta.failureCount, 2)
    assert.equal(context.failureNav.state.seq, null)
    assert.equal(context.failureNav.state.index, null)
    assert.equal(context.drawerData, null)
    assert.equal(select('#drawer').hidden, true)
    assert.equal(context.currentT, 1000)
    assert.equal(context.playing, false)
    assert.equal(context.following, false)
  })
})

test('实时投影：following=true 时仍推进到新增日志末尾', async () => {
  const file = join(root, 'following.ndjson')
  writeFileSync(file, encode([row(0, 'tool.call', { tool: 'shell' }), row(1, 'tool.result', { ok: true })]))
  await withApp(file, async (context) => {
    context.following = true
    appendFileSync(file, encode([row(2, 'tool.call', { tool: 'shell' }, 'new', 2000), row(3, 'tool.result', { ok: false }, 'new', 2000)]))
    await context.liveTick()
    assert.equal(context.currentT, 2000)
    assert.equal(context.state.stats.events, 4)
    assert.equal(context.following, true)
    assert.equal(context.playing, false)
  })
})
