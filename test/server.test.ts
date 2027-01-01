import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { startServer } from '../src/server.ts'

const fixture = fileURLToPath(new URL('../fixtures/mission-demo.ndjson', import.meta.url))

test('startServer reports the actual ephemeral port and closes it', async () => {
  const server = await startServer({ file: fixture, host: '127.0.0.1', port: 0 })
  try {
    const url = new URL(server.url)
    assert.ok(server.port > 0)
    assert.equal(Number(url.port), server.port)
    assert.equal(url.hostname, '127.0.0.1')
    const response = await fetch(server.url)
    assert.equal(response.status, 200)
    assert.match(await response.text(), /agent-blackbox|会话/)
  } finally {
    await server.close()
    await assert.rejects(fetch(server.url))
  }
})
