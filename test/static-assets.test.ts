/**
 * 静态资源一致性
 * ==============
 * 白屏最常见的根因：index.html 引用了 app.js，而 app.js 里 import 的模块
 * 在 web/ 目录里不存在（或插件安装包没带上）——浏览器会静默卡在骨架屏。
 * 这里在 CI 阶段就把这类问题拦住。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const WEB = fileURLToPath(new URL('../web/', import.meta.url))
const read = (name: string): string => readFileSync(new URL(name, `file://${WEB}`), 'utf8')

test('app.js 里 import 的本地模块都真实存在', () => {
  const app = read('app.js')
  const specs = [...app.matchAll(/from\s+'\.\/([\w.-]+\.js)'/g)].map((m) => m[1]!)
  assert.ok(specs.length > 0, 'app.js 应当有本地模块 import')
  for (const spec of specs) {
    assert.ok(existsSync(new URL(spec, `file://${WEB}`)), `缺少模块：web/${spec}`)
  }
})

test('index.html 引用的入口脚本存在，且带启动兜底', () => {
  const html = read('index.html')
  assert.match(html, /<script type="module" src="app\.js"/, '缺少入口模块')
  assert.ok(existsSync(new URL('app.js', `file://${WEB}`)))
  // JS 未执行/加载失败时也必须能显示状态与失败提示
  assert.match(html, /id="bootStatus"/)
  assert.match(html, /__bbBootDone/)
  assert.match(html, /前端资源加载失败|前端脚本未能启动/, '缺少模块加载失败的兜底提示')
  assert.match(html, /id="bootSkeleton"|class="boot-skeleton"/, '缺少静态启动骨架')
})

test('读取完整会话会把 full=1 带到数据请求，并说明读取范围', () => {
  const app = read('app.js')
  const start = app.indexOf('function withFile(path) {')
  const end = app.indexOf('\nasync function api', start)
  assert.ok(start >= 0 && end > start, '找不到 API URL 构造逻辑')
  const withFile = new Function('sessionFile', 'location', `${app.slice(start, end)}; return withFile`) as (
    sessionFile: () => string | null,
    location: { search: string },
  ) => (path: string) => string

  const fullRequest = withFile(() => '/sessions/a b.ndjson', { search: '?full=1' })
  assert.equal(fullRequest('api/meta'), 'api/meta?file=%2Fsessions%2Fa+b.ndjson&full=1')
  assert.equal(
    fullRequest('api/sessions?limit=300&offset=0'),
    'api/sessions?limit=300&offset=0&file=%2Fsessions%2Fa+b.ndjson&full=1',
  )
  const retryRequest = new URL(fullRequest('api/retries?at=100&limit=500'), 'http://localhost/')
  assert.deepEqual(retryRequest.searchParams.getAll('full'), ['1'], '重试请求只能带一个 full 参数')
  assert.equal(withFile(() => null, { search: '?full=1' })('api/meta'), 'api/meta?full=1')
  assert.equal(
    withFile(() => '/sessions/a b.ndjson', { search: '?full=0' })('api/meta'),
    'api/meta?file=%2Fsessions%2Fa+b.ndjson',
  )
  assert.equal(withFile(() => null, { search: '' })('api/meta'), 'api/meta')
  assert.match(app, /大会话默认只读取末尾 .*读取完整文件可能需要更久/)
  assert.match(app, /action\.textContent = '读取完整会话'/)
  assert.match(app, /`超长记录：\$\{d\.truncatedEvents\} 条（仅显示前 4,000 字符）`/)
})

test('页面引用的样式与图标文件存在', () => {
  for (const name of ['style.css', 'icons.js', 'theme.js', 'tooltip.js', 'pins.js', 'timeline-math.js']) {
    assert.ok(existsSync(new URL(name, `file://${WEB}`)), `缺少 web/${name}`)
  }
  const html = read('index.html')
  assert.match(html, /href="style\.css"/)
})

test('总览/对比页面引用的脚本存在', () => {
  const pages: Array<[string, string]> = [
    ['overview.html', 'overview.js'],
    ['compare.html', 'compare.js'],
  ]
  for (const [page, script] of pages) {
    const html = read(page)
    assert.match(html, new RegExp(`src="${script.replace('.', '\\.')}"`), `${page} 未引用 ${script}`)
    assert.ok(existsSync(new URL(script, `file://${WEB}`)), `缺少 web/${script}`)
  }
})

test('可靠性页面及其 view model 资源存在并可从主 UI 导航', () => {
  const reliability = read('reliability.html')
  const reliabilityScript = read('reliability.js')
  const fileCompareHandler = reliabilityScript.slice(reliabilityScript.indexOf("for (const side of ['before', 'after'])"), reliabilityScript.indexOf("$('#clearComparison')"))
  assert.match(reliability, /src="reliability\.js"/)
  assert.match(reliabilityScript, /from '\.\/reliability-view\.js'/)
  assert.match(read('index.html'), /href="reliability"[^>]*aria-label="可靠性模式"/)
  assert.match(read('overview.html'), /href="reliability"[^>]*aria-label="可靠性模式"/)
  for (const name of ['reliability-comparison.js', 'reliability-labels.js']) {
    assert.ok(existsSync(new URL(name, `file://${WEB}`)), `缺少 web/${name}`)
    assert.ok(existsSync(new URL(name.replace('.js', '.d.ts'), `file://${WEB}`)), `缺少 web/${name.replace('.js', '.d.ts')}`)
  }
  assert.match(reliability, /downloadSnapshot/)
  assert.match(reliability, /beforeSnapshot/)
  assert.match(reliability, /afterSnapshot/)
  assert.match(reliability, /id="sameSessionSet"/, '用户需要明确确认两份 snapshot 来自同一批会话')
  assert.match(reliabilityScript, /sameSessionSet: \$\('#sameSessionSet'\)\.checked/, '页面比较必须把会话集合确认传入比较器')
  assert.match(reliabilityScript, /\$\('#sameSessionSet'\)\.checked = false/, '替换 snapshot 后必须重置旧的会话集合确认')
  assert.match(reliabilityScript, /new URLSearchParams\(\{ file: button\.dataset\.file, seq: button\.dataset\.seq \}\)/)
  assert.match(reliability, /@media \(max-width: 680px\)/, '窄屏必须切换可靠性卡片布局')
  assert.match(reliability, /\.rel-files \{ flex-direction: column; \}/, '窄屏快照选择器必须竖排')
  assert.match(reliability, /\.rel-table-scroll \{ overflow-x: auto; max-width: 100%; \}/, '窄屏比较表格应在自身容器横向滚动')
  assert.match(reliabilityScript, /无法读取该快照：请选择格式正确、大小不超过 2 MiB 的匿名快照/)
  assert.match(fileCompareHandler, /await file\.text\(\)/, 'snapshot 应在浏览器本地读取')
  assert.match(fileCompareHandler, /file\.size > 2 \* 1024 \* 1024/)
  assert.doesNotMatch(fileCompareHandler, /fetch\(/, 'snapshot 比较不得上传本地文件')
  assert.match(reliability, /main\.rel-page \{ grid-row: 2;/, '可靠性页 main 必须落在 header 后的可视行')
})

test('事件 seq 深链保留所选会话并精确打开事件详情', () => {
  const app = read('app.js')
  const restoreStart = app.indexOf('async function restoreSavedSession()')
  const restoreEnd = app.indexOf('\nfunction withFile', restoreStart)
  const restore = app.slice(restoreStart, restoreEnd)
  assert.ok(restoreStart >= 0 && restoreEnd > restoreStart, '找不到会话恢复逻辑')
  assert.match(restore, /if \(fromUrl\)[\s\S]*?return/, 'URL 中明确指定 file 时不应被已保存会话覆盖')
  assert.match(restore, /url\.searchParams\.set\('file', saved\)/, '恢复已保存会话时应保留其它 URL 参数')

  const bootStart = app.indexOf('await restoreSavedSession()')
  const bootEnd = app.indexOf("mark_('load-static-end')", bootStart)
  const boot = app.slice(bootStart, app.indexOf('\n  } catch (err)', bootEnd))
  assert.ok(bootStart >= 0 && bootEnd > bootStart, '找不到页面启动逻辑')
  assert.match(boot, /params\.getAll\('seq'\)/, '必须检查唯一 seq 参数')
  assert.match(boot, /api\(`api\/events\?seq=\$\{encodeURIComponent\(deepSeq\)\}`\)/, '必须按序号请求精确事件')
  assert.match(boot, /await seek\(event\.t\)[\s\S]*?openDrawer\(event\)/, '定位后必须打开该序号事件详情')
})
