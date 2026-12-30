#!/usr/bin/env node

import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'

const scriptPath = fileURLToPath(import.meta.url)
const repository = resolve(join(fileURLToPath(new URL('..', import.meta.url))))

if (process.argv[2] === '--runtime') {
  await runDshRuntime()
} else if (process.argv[2] === '--verify') {
  await verifyCapturedSession()
} else {
  await runAcceptance({ prepareUI: process.argv[2] === '--prepare-ui' })
}

async function runAcceptance({ prepareUI = false } = {}) {
  const appCandidates = process.env.DSH_APP_PATH
    ? [resolve(process.env.DSH_APP_PATH)]
    : ['/Applications/DSH NEXT.app', '/Applications/DSH.app']
  const appPath = await firstExistingApp(appCandidates)
  if (!appPath) {
    console.error('缺少本机 DSH .app。请设置 DSH_APP_PATH 指向 .app 目录后重试。')
    process.exitCode = 2
    return
  }

  const appName = appPath.split('/').at(-1).replace(/\.app$/, '')
  const electron = join(appPath, 'Contents', 'MacOS', appName)
  const asar = join(appPath, 'Contents', 'Resources', 'app.asar')
  const temporaryRoot = await mkdtemp(join(tmpdir(), 'agent-blackbox-dsh-retry-'))
  const baselineWorktree = join(temporaryRoot, 'baseline-e001da8')
  let worktreeAttempted = false
  let preserveTemporaryRoot = false
  let cleanupFailed = false

  try {
    worktreeAttempted = true
    const worktree = spawnSync('git', ['worktree', 'add', '--detach', baselineWorktree, 'e001da8'], {
      cwd: repository,
      encoding: 'utf8',
      timeout: 15_000,
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin:/usr/local/bin' },
    })
    if (worktree.status !== 0) {
      throw new Error('无法创建临时 e001da8 基线 worktree；请确认本地提交存在且 git worktree 可用。')
    }

    const capturePath = join(temporaryRoot, 'captured-at-retry-start.jsonl')
    const resultPath = join(temporaryRoot, 'runtime-result.json')
    const runtime = spawnSync(electron, [scriptPath, '--runtime'], {
      encoding: 'utf8',
      timeout: 20_000,
      env: {
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        HOME: temporaryRoot,
        DSH_HOME: temporaryRoot,
        TMPDIR: temporaryRoot,
        ELECTRON_RUN_AS_NODE: '1',
        BLACKBOX_DSH_ASAR: asar,
        ...(process.env.DSH_RUNTIME_MODULE_ROOT
          ? { BLACKBOX_DSH_MODULE_ROOT: resolve(process.env.DSH_RUNTIME_MODULE_ROOT) }
          : {}),
        BLACKBOX_PROBE_TMP: temporaryRoot,
        BLACKBOX_CAPTURE_LOG: capturePath,
        BLACKBOX_RESULT_PATH: resultPath,
        BLACKBOX_SESSION_COMPRESSION: prepareUI ? 'zstd' : 'none',
      },
    })
    if (runtime.error || runtime.status !== 0) {
      const detail = runtime.error?.message ?? (runtime.stderr || runtime.stdout || '').trim().slice(-1200)
      throw new Error('隔离 DSH runtime 验收失败' + (detail ? '：' + detail : ''))
    }

    const verifier = spawnSync(process.execPath, ['--experimental-strip-types', scriptPath, '--verify'], {
      cwd: repository,
      encoding: 'utf8',
      timeout: 15_000,
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin:/usr/local/bin',
        BLACKBOX_REPOSITORY: repository,
        BLACKBOX_BASELINE: baselineWorktree,
        BLACKBOX_CAPTURE_LOG: capturePath,
        BLACKBOX_RESULT_PATH: resultPath,
      },
    })
    if (verifier.error || verifier.status !== 0) {
      const detail = verifier.error?.message ?? (verifier.stderr || verifier.stdout || '').trim().slice(-1200)
      throw new Error('隔离样本验收失败' + (detail ? '：' + detail : ''))
    }
    if (prepareUI && verifier.status === 0) {
      preserveTemporaryRoot = true
      const sessionsDir = join(temporaryRoot, 'sessions')
      const report = JSON.parse(verifier.stdout)
      process.stdout.write(JSON.stringify({ ...report, uiSessionsDir: sessionsDir }) + '\n')
    } else {
      process.stdout.write(verifier.stdout)
    }
  } finally {
    if (worktreeAttempted) {
      const removed = spawnSync('git', ['worktree', 'remove', '--force', baselineWorktree], {
        cwd: repository,
        encoding: 'utf8',
        timeout: 15_000,
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin:/usr/local/bin' },
      })
      if (removed.status !== 0) {
        const listed = spawnSync('git', ['worktree', 'list', '--porcelain'], {
          cwd: repository,
          encoding: 'utf8',
          timeout: 15_000,
          env: { PATH: process.env.PATH ?? '/usr/bin:/bin:/usr/local/bin' },
        })
        if (listed.error || listed.status !== 0 || listed.stdout.includes('worktree ' + baselineWorktree)) {
          preserveTemporaryRoot = true
          cleanupFailed = true
          console.error('临时基线 worktree 清理状态未确认；已保留目录以免破坏 Git worktree 注册：' + temporaryRoot)
        }
      }
      if (cleanupFailed) {
        process.exitCode = 1
      }
    }
    if (!preserveTemporaryRoot) await rm(temporaryRoot, { recursive: true, force: true })
  }
}

async function firstExistingApp(candidates) {
  for (const candidate of candidates) {
    try {
      await stat(join(candidate, 'Contents', 'Resources', 'app.asar'))
      return candidate
    } catch {}
  }
  return undefined
}

async function runDshRuntime() {
  const moduleRoot = process.env.BLACKBOX_DSH_MODULE_ROOT
  const base = moduleRoot ?? process.env.BLACKBOX_DSH_ASAR + '/node_modules/@deepseek-ai'
  const temporaryRoot = process.env.BLACKBOX_PROBE_TMP
  const capturedLog = process.env.BLACKBOX_CAPTURE_LOG
  const resultPath = process.env.BLACKBOX_RESULT_PATH
  if (!process.env.BLACKBOX_DSH_ASAR || !temporaryRoot || !capturedLog || !resultPath) {
    throw new Error('Missing isolated runtime paths')
  }

  const net = await import('node:net')
  const http = await import('node:http')
  const { createRequire, syncBuiltinESMExports } = await import('node:module')
  const dns = createRequire(import.meta.url)('node:dns')
  const dnsPromises = createRequire(import.meta.url)('node:dns/promises')
  const originalConnect = net.Socket.prototype.connect
  const isLoopback = (host) => host === 'localhost' || host === '::1' || host.startsWith('127.') || host.startsWith('::ffff:127.')
  let blockedNetworkAttempts = 0
  const blockNetwork = () => {
    blockedNetworkAttempts++
    throw new Error('Blocked non-loopback network operation')
  }

  net.Socket.prototype.connect = function (...args) {
    const address = Array.isArray(args[0]) ? args[0][0] : args[0]
    const host = typeof address === 'object' && address !== null ? address.host : args[1]
    if (typeof host !== 'string' || !isLoopback(host)) blockNetwork()
    return originalConnect.apply(this, args)
  }
  dns.lookup = function (host, ...args) {
    const callback = args.at(-1)
    if (typeof host !== 'string' || !isLoopback(host) || typeof callback !== 'function') blockNetwork()
    const address = host === 'localhost' ? '127.0.0.1' : host
    callback(null, address, address.includes(':') ? 6 : 4)
  }
  const dnsMethods = ['resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCaa', 'resolveCname', 'resolveMx', 'resolveNaptr', 'resolveNs', 'resolvePtr', 'resolveSoa', 'resolveSrv', 'resolveTlsa', 'resolveTxt', 'reverse']
  for (const method of dnsMethods) {
    for (const api of [dns, dns.promises, dnsPromises]) {
      if (typeof api[method] === 'function') api[method] = blockNetwork
    }
  }
  dns.lookup = function (host, ...args) {
    const callback = args.at(-1)
    if (typeof host !== 'string' || !isLoopback(host) || typeof callback !== 'function') blockNetwork()
    const address = host === 'localhost' ? '127.0.0.1' : host
    callback(null, address, address.includes(':') ? 6 : 4)
  }
  dns.promises.lookup = blockNetwork
  dnsPromises.lookup = blockNetwork
  const resolverPrototypes = new Set([dns.Resolver, dns.promises.Resolver, dnsPromises.Resolver]
    .filter((Resolver) => typeof Resolver === 'function')
    .map((Resolver) => Resolver.prototype))
  for (const prototype of resolverPrototypes) {
    for (const method of Object.getOwnPropertyNames(prototype)) {
      if (method !== 'constructor' && typeof prototype[method] === 'function') prototype[method] = blockNetwork
    }
  }
  if ([...resolverPrototypes].some((prototype) => Object.getOwnPropertyNames(prototype)
    .some((method) => method !== 'constructor' && prototype[method] !== blockNetwork))) {
    throw new Error('Failed to guard node:dns Resolver methods')
  }
  const dgram = await import('node:dgram')
  for (const method of ['bind', 'connect', 'send']) dgram.Socket.prototype[method] = blockNetwork
  syncBuiltinESMExports()

  const loadDshModule = (name) => import(pathToFileURL(join(base, name, 'lib/index.js')).href)
  const { Context } = await loadDshModule('cordis')
  const { LlmAdapter } = await loadDshModule('dsh-llm')
  const context = new Context()
  const server = http.createServer()
  let requests = 0
  let releaseSecondRequest
  let notifySecondRequest
  const secondRequest = new Promise((resolveSecond) => { notifySecondRequest = resolveSecond })
  let sessionHandle
  const timeout = setTimeout(() => {
    try {
      const cancellation = sessionHandle?.agent.cancel({ kind: 'user' })
      if (cancellation && typeof cancellation.catch === 'function') cancellation.catch(() => {})
    } catch {}
  }, 10_000)

  try {
    await new Promise((resolveListen, rejectListen) => {
      server.once('error', rejectListen)
      server.listen(0, '127.0.0.1', resolveListen)
    })
    const endpoint = 'http://127.0.0.1:' + server.address().port + '/controlled-retry'
    server.on('request', (request, response) => {
      requests++
      if (request.method !== 'POST' || request.url !== '/controlled-retry') {
        response.writeHead(404).end()
      } else if (requests === 1) {
        response.writeHead(503, { 'content-type': 'application/json' })
        response.end('{"error":"controlled local retry"}')
      } else if (requests === 2) {
        releaseSecondRequest = () => {
          response.writeHead(200, { 'content-type': 'application/json' })
          response.end('{"ok":true}')
        }
        notifySecondRequest()
      } else {
        response.writeHead(500).end()
      }
    })

    class LoopbackProvider extends LlmAdapter {
      providerRetryPolicy() {
        return { mode: 'normal', maxRetries: 1, retryableCodes: ['SERVER'], initialDelayMs: 10, maxDelayMs: 10, jitterRatio: 0 }
      }

      async *stream(options) {
        const response = await fetch(endpoint, { method: 'POST', body: 'controlled probe', signal: options.signal })
        await response.text()
        if (response.status === 503) {
          yield { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'controlled local retry', status: 503 } } }
        } else if (response.status === 200) {
          yield { type: 'finish', reason: { kind: 'stop' } }
        } else {
          throw new Error('Unexpected loopback provider response')
        }
      }
    }

    for (const name of [
      'dsh-session-persistence-jsonl',
      'dsh-session-data-persisted',
      'dsh-session-store',
      'dsh-session-projection',
      'dsh-agent',
      'dsh-system-prompt',
      'dsh-tools',
      'dsh-tool-registry-native',
      'dsh-llm',
      'dsh-agent-loop',
      'dsh-llm-retry',
    ]) {
      const plugin = await loadDshModule(name)
      await context.plugin(plugin.default ?? plugin, name === 'dsh-session-persistence-jsonl'
        ? { root: join(temporaryRoot, 'sessions'), compression: process.env.BLACKBOX_SESSION_COMPRESSION ?? 'none' }
        : {})
    }

    context.llm.registerAdapter(['blackbox-local-probe'], new LoopbackProvider())
    sessionHandle = await context.agents.create({
      sessionId: 'blackbox-local-probe-' + Date.now(),
      agentOptions: { provider: 'blackbox-local-probe', model: 'stub' },
      meta: { cwd: temporaryRoot },
    })
    sessionHandle.agent.followup({
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: 'Local controlled retry probe.' }],
      source: { kind: 'user' },
    })
    await withTimeout(
      secondRequest,
      5_000,
      'Second loopback request timed out',
    )
    sessionHandle.agent.session.append('web/deepseek-search-llm-request', { probe: 'local-controlled-retry' })

    const sessionDirectory = join(temporaryRoot, 'sessions')
    let logPath
    for (let attempt = 0; attempt < 100; attempt++) {
      logPath = await findSessionLog(sessionDirectory)
      if (logPath && (await readSessionLog(logPath)).includes('"type":"llm/retry-started"')) break
      await new Promise((resolveWait) => setTimeout(resolveWait, 10))
    }
    if (!logPath || !(await readSessionLog(logPath)).includes('"type":"llm/retry-started"')) {
      throw new Error('DSH did not persist retry-started before the bounded deadline')
    }
    if (requests !== 2 || typeof releaseSecondRequest !== 'function') throw new Error('Expected exactly one retry request')
    await writeFile(capturedLog, await readSessionLog(logPath), { mode: 0o600 })
    releaseSecondRequest()
    await withTimeout(
      sessionHandle.agent.whenIdle(),
      5_000,
      'DSH agent completion timed out',
    )
    await writeFile(resultPath, JSON.stringify({ requests, completed: true, blockedNetworkAttempts }), { mode: 0o600 })
  } finally {
    clearTimeout(timeout)
    if (sessionHandle) {
      try { await sessionHandle.agent.cancel({ kind: 'user' }) } catch {}
    }
    server.closeAllConnections()
    await new Promise((resolveClose) => server.close(() => resolveClose()))
    await sessionHandle?.dispose().catch(() => {})
    await context.fiber.dispose().catch(() => {})
  }
}

async function withTimeout(promise, milliseconds, message) {
  let timer
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), milliseconds) }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function findSessionLog(directory, depth = 0) {
  if (depth > 4) return undefined
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isFile() && (entry.name === 'session.v4.jsonl' || entry.name === 'session.v4.jsonl.zstd')) return path
    if (entry.isDirectory()) {
      const found = await findSessionLog(path, depth + 1)
      if (found) return found
    }
  }
  return undefined
}

async function readSessionLog(path) {
  const content = await readFile(path)
  return path.endsWith('.zstd') ? zstdDecompressSync(content).toString('utf8') : content.toString('utf8')
}

async function verifyCapturedSession() {
  const rows = (await readFile(process.env.BLACKBOX_CAPTURE_LOG, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
  const runtimeResult = JSON.parse(await readFile(process.env.BLACKBOX_RESULT_PATH, 'utf8'))
  const userMessages = rows.filter((row) => row.type === 'user/message')
  if (userMessages.length !== 1 || typeof userMessages[0].data?.id !== 'string' || userMessages[0].data.role !== 'user') {
    throw new Error('受控 DSH 样本必须包含一条带 id 的 user/message，供最新宿主打开。')
  }
  const candidateRoot = process.env.BLACKBOX_REPOSITORY
  const baselineRoot = process.env.BLACKBOX_BASELINE
  const [candidateAdapter, candidateAnalyzer, baselineAdapter, baselineAnalyzer] = await Promise.all([
    import(pathToFileURL(join(candidateRoot, 'src/adapters/dsh.ts')).href),
    import(pathToFileURL(join(candidateRoot, 'src/reliability.ts')).href),
    import(pathToFileURL(join(baselineRoot, 'src/adapters/dsh.ts')).href),
    import(pathToFileURL(join(baselineRoot, 'src/reliability.ts')).href),
  ])
  const countProductMatches = (adapterModule, analyzerModule) => {
    const drafts = []
    const adapter = adapterModule.dshAdapter.create({ session: 'anonymous', agent: 'dsh', runtime: 'dsh' }, (event) => drafts.push(event))
    for (const row of rows) adapter.onLine(JSON.stringify(row))
    const events = drafts.map((event, index) => ({
      ...event,
      v: 1,
      seq: index,
      t: event.t ?? 0,
      run: 'anonymous',
      session: 'anonymous',
      agent: 'dsh',
    }))
    return analyzerModule.analyzeReliabilitySession({
      runtime: 'dsh',
      sessionId: 'anonymous',
      file: 'anonymous',
      events,
      partial: false,
    }).filter((pattern) => pattern.kind === 'retry_started_no_activity')
      .reduce((count, pattern) => count + pattern.occurrenceCount, 0)
  }
  const scheduled = rows.filter((row) => row.type === 'llm/retry')
  const started = rows.filter((row) => row.type === 'llm/retry-started')
  const hasActivityAfterStart = (retry) => rows.some((row) => {
    if ((row.type !== 'assistant/attempt' && row.type !== 'assistant/message') || row.seq <= retry.seq) return false
    return row.data?.turn === retry.data?.turn && row.data?.step === retry.data?.step
  })
  const paired = scheduled.length === 1 && started.length === 1 &&
    Number.isSafeInteger(scheduled[0].seq) && Number.isSafeInteger(started[0].seq) &&
    scheduled[0].seq < started[0].seq &&
    scheduled[0].data?.retryId === started[0].data?.retryId &&
    scheduled[0].data?.retry === started[0].data?.retry &&
    scheduled[0].data?.turn === started[0].data?.turn &&
    scheduled[0].data?.step === started[0].data?.step
  const oracle = paired && !hasActivityAfterStart(started[0]) ? 1 : 0
  const before = countProductMatches(baselineAdapter, baselineAnalyzer)
  const candidate = countProductMatches(candidateAdapter, candidateAnalyzer)

  if (!runtimeResult.completed || runtimeResult.requests !== 2 || runtimeResult.blockedNetworkAttempts !== 0 || oracle !== 1 || before !== 0 || candidate !== 1) {
    throw new Error('受控 DSH 样本结果为 before=' + before + '、candidate=' + candidate + '、oracle=' + oracle + '、rows=' + rows.length + '。')
  }
  process.stdout.write(JSON.stringify({
    requests: runtimeResult.requests,
    scheduled: scheduled.length,
    started: started.length,
    before,
    candidate,
    oracle,
    nonLoopbackNetworkAttempts: runtimeResult.blockedNetworkAttempts,
  }) + '\n')
}
