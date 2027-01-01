import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { applyDesktopCacheDefaults } from '../src/desktop-server.ts'

test('desktop cache defaults are outside DSH data and respect explicit overrides', () => {
  const previous = {
    overview: process.env['BLACKBOX_CACHE'],
    events: process.env['BLACKBOX_EVENT_CACHE'],
    snapshots: process.env['BLACKBOX_SNAPSHOT_CACHE'],
  }
  try {
    process.env['BLACKBOX_CACHE'] = ''
    process.env['BLACKBOX_EVENT_CACHE'] = ''
    process.env['BLACKBOX_SNAPSHOT_CACHE'] = ''
    applyDesktopCacheDefaults('/tmp/desktop-home')
    assert.equal(process.env['BLACKBOX_CACHE'], '/tmp/desktop-home/Library/Caches/AgentBlackbox/overview-cache.json')
    assert.equal(process.env['BLACKBOX_EVENT_CACHE'], '/tmp/desktop-home/Library/Caches/AgentBlackbox/events')
    assert.equal(process.env['BLACKBOX_SNAPSHOT_CACHE'], '/tmp/desktop-home/Library/Caches/AgentBlackbox/snapshots')
    assert.equal(process.env['BLACKBOX_CACHE']?.startsWith('/tmp/desktop-home/.dsh'), false)

    process.env['BLACKBOX_CACHE'] = '/tmp/custom/overview.json'
    applyDesktopCacheDefaults('/tmp/another-home')
    assert.equal(process.env['BLACKBOX_CACHE'], '/tmp/custom/overview.json')
  } finally {
    if (previous.overview === undefined) delete process.env['BLACKBOX_CACHE']
    else process.env['BLACKBOX_CACHE'] = previous.overview
    if (previous.events === undefined) delete process.env['BLACKBOX_EVENT_CACHE']
    else process.env['BLACKBOX_EVENT_CACHE'] = previous.events
    if (previous.snapshots === undefined) delete process.env['BLACKBOX_SNAPSHOT_CACHE']
    else process.env['BLACKBOX_SNAPSHOT_CACHE'] = previous.snapshots
  }
})

test('desktop sidecar emits one ready URL, serves the UI, and stops on SIGTERM', async () => {
  const root = mkdtempSync(join(tmpdir(), 'blackbox-desktop-sidecar-'))
  const childPath = fileURLToPath(new URL('../src/desktop-server.ts', import.meta.url))
  const child = spawn(process.execPath, [childPath], {
    env: {
      ...process.env,
      DSH_SESSIONS_DIR: join(root, 'dsh-sessions'),
      CLAUDE_PROJECTS_DIR: join(root, 'claude-projects'),
      CODEX_SESSIONS_DIR: join(root, 'codex-sessions'),
      BLACKBOX_CACHE: join(root, 'cache', 'overview-cache.json'),
      BLACKBOX_EVENT_CACHE: join(root, 'cache', 'events'),
      BLACKBOX_SNAPSHOT_CACHE: join(root, 'cache', 'snapshots'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', (data: string) => (stdout += data))
  child.stderr.setEncoding('utf8').on('data', (data: string) => (stderr += data))

  try {
    const url = await new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`READY timeout; stderr=${stderr}`)), 10_000)
      const inspect = (): void => {
        const matches = [...stdout.matchAll(/^READY (http:\/\/127\.0\.0\.1:\d+\/overview)$/gm)]
        if (matches.length > 1) {
          clearTimeout(timeout)
          reject(new Error(`expected one READY line, got ${matches.length}`))
        } else if (matches.length === 1) {
          clearTimeout(timeout)
          resolve(matches[0]![1]!)
        }
      }
      child.stdout.on('data', inspect)
      child.once('error', (error) => {
        clearTimeout(timeout)
        reject(error)
      })
      child.once('exit', (code) => {
        clearTimeout(timeout)
        reject(new Error(`desktop sidecar exited before READY (code=${code}); stderr=${stderr}`))
      })
      inspect()
    })

    const response = await fetch(url)
    assert.equal(response.status, 200)
    assert.match(await response.text(), /agent-blackbox|会话/)

    const exited = once(child, 'exit')
    child.kill('SIGTERM')
    const [code, signal] = await exited
    assert.equal(code, 0, `stderr=${stderr}`)
    assert.equal(signal, null)
    assert.equal((stdout.match(/^READY /gm) ?? []).length, 1)
    assert.match(stdout, /^STOPPED\n/m)
    await assert.rejects(fetch(url))
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
      await once(child, 'exit').catch(() => undefined)
    }
    rmSync(root, { recursive: true, force: true })
  }
})

test('desktop sidecar exits when its owning app disappears', async () => {
  const root = mkdtempSync(join(tmpdir(), 'blackbox-desktop-parent-'))
  const childPath = fileURLToPath(new URL('../src/desktop-server.ts', import.meta.url))
  const parent = spawn('/bin/sleep', ['60'], { stdio: 'ignore' })
  await once(parent, 'spawn')
  const child = spawn(process.execPath, [childPath], {
    env: {
      ...process.env,
      DSH_SESSIONS_DIR: join(root, 'dsh-sessions'),
      CLAUDE_PROJECTS_DIR: join(root, 'claude-projects'),
      CODEX_SESSIONS_DIR: join(root, 'codex-sessions'),
      BLACKBOX_PARENT_PID: String(parent.pid),
      BLACKBOX_CACHE: join(root, 'cache', 'overview-cache.json'),
      BLACKBOX_EVENT_CACHE: join(root, 'cache', 'events'),
      BLACKBOX_SNAPSHOT_CACHE: join(root, 'cache', 'snapshots'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  let timeout: NodeJS.Timeout | undefined
  let readyTimeout: NodeJS.Timeout | undefined
  child.stdout.setEncoding('utf8').on('data', (data: string) => (stdout += data))
  child.stderr.setEncoding('utf8').on('data', (data: string) => (stderr += data))

  try {
    await new Promise<void>((resolve, reject) => {
      readyTimeout = setTimeout(() => reject(new Error(`READY timeout; stderr=${stderr}`)), 10_000)
      const inspect = (): void => {
        if (/^READY http:\/\/127\.0\.0\.1:\d+\/overview$/m.test(stdout)) {
          if (readyTimeout !== undefined) clearTimeout(readyTimeout)
          resolve()
        }
      }
      child.stdout.on('data', inspect)
      child.once('error', reject)
      child.once('exit', (code) => reject(new Error(`sidecar exited before READY (code=${code}); stderr=${stderr}`)))
      inspect()
    })
    const exited = once(child, 'exit')
    const parentExited = once(parent, 'exit')
    parent.kill('SIGTERM')
    await parentExited
    const [code, signal] = await Promise.race([
      exited,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error(`parent watchdog timeout; stdout=${stdout}; stderr=${stderr}`)), 30_000)
      }),
    ])
    assert.equal(code, 0, `stderr=${stderr}`)
    assert.equal(signal, null)
    assert.match(stdout, /^READY http:\/\/127\.0\.0\.1:\d+\/overview$/m)
    assert.match(stdout, /^STOPPED$/m)
  } finally {
    if (readyTimeout !== undefined) clearTimeout(readyTimeout)
    if (timeout !== undefined) clearTimeout(timeout)
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
      await once(child, 'exit').catch(() => undefined)
    }
    if (parent.exitCode === null && parent.signalCode === null) {
      parent.kill('SIGKILL')
      await once(parent, 'exit').catch(() => undefined)
    }
    rmSync(root, { recursive: true, force: true })
  }
})
