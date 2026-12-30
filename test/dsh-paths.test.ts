import { test } from 'node:test'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { defaultRoots } from '../src/sources.ts'
import { sessionsRoot } from '../src/live.ts'

test('DSH sessions follow DSH_HOME unless DSH_SESSIONS_DIR overrides it', () => {
  const previousHome = process.env['DSH_HOME']
  const previousSessions = process.env['DSH_SESSIONS_DIR']
  try {
    delete process.env['DSH_SESSIONS_DIR']
    process.env['DSH_HOME'] = '/tmp/isolated-dsh-home'
    assert.equal(defaultRoots().dsh, '/tmp/isolated-dsh-home/sessions')
    assert.equal(sessionsRoot(), '/tmp/isolated-dsh-home/sessions')

    process.env['DSH_SESSIONS_DIR'] = '/tmp/explicit-dsh-sessions'
    assert.equal(defaultRoots().dsh, '/tmp/explicit-dsh-sessions')
    assert.equal(sessionsRoot(), '/tmp/explicit-dsh-sessions')
  } finally {
    if (previousHome === undefined) delete process.env['DSH_HOME']
    else process.env['DSH_HOME'] = previousHome
    if (previousSessions === undefined) delete process.env['DSH_SESSIONS_DIR']
    else process.env['DSH_SESSIONS_DIR'] = previousSessions
  }
  assert.equal(sessionsRoot(), previousSessions ?? join(homedir(), '.dsh', 'sessions'))
})
