import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { writeJsonAtomic } from '../src/atomic.mjs'
import { autoHandoffSteps, runHandoff, projectHandoff } from '../src/handoff.mjs'
import { claimCoordinator, currentLease, coordinatorStatus, changeTasks, statePaths, LeaseError, withStateLock } from '../src/coordinator.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tm234-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const paths = statePaths(dir)
  const initial = claimCoordinator(dir, 'old').token
  const args = { id: 'ticket', from: 'old', to: 'new' }
  const publicData = [], staged = [], returned = [], moves = [], stops = []
  const lease = () => currentLease(dir)
  const change = (token, id) => changeTasks(dir, { action: 'add', item: { id } }, { token })
  const opened = { sessionId: 'recipient' }
  const state = { lastSeq: 0, nextAction: 'wait', openTasks: [] }
  let now = 0, ok = true
  const deps = {
    legacyUnverified: true, now: () => now, sleep: async ms => { now += ms },
    readState: () => state,
    openSession: input => { publicData.push(input); return opened },
    sendMessage: (...msg) => publicData.push(msg),
    readReply: () => ({ ack: { ...state, handoffId: args.id }, tick: { registered: true, own: true, firedAt: now }, cycle: { at: now, ok } }),
    readLease: lease,
    stageToken: (id, value) => { staged.push({ id, value }); return true },
    moveLease: (next, expected) => withStateLock(dir, () => {
      if (lease().token !== expected.token) throw Error('lost CAS')
      moves.push(next.current)
      writeJsonAtomic(paths.availability, { ...JSON.parse(readFileSync(paths.availability, 'utf8')), coordinator: next })
    }),
    adoptToken: value => { returned.push(value) },
    stopOld: id => { stops.push(id) }
  }
  const steps = () => autoHandoffSteps({ ...args, deps, readMs: 30, pollMs: 2, trialMs: 4 })
  async function run(success = true) {
    ok = success
    const result = await runHandoff({ ...args, steps: steps(), emit: e => publicData.push(e) })
    publicData.push(result, projectHandoff(publicData), coordinatorStatus(dir))
    return result
  }
  function redacted() {
    const text = JSON.stringify([publicData, coordinatorStatus(dir), readFileSync(paths.log, 'utf8')])
    const secrets = [initial, ...staged.map(s => s.value), ...returned, lease().token]
    assert.ok(secrets.every(value => !text.includes(value)), 'private credential in public data')
  }
  return { deps, steps, opened, run, initial, staged, returned, moves, stops, change, lease, redacted }
}

test('C1 explicit drill with both private ports and no fallback', t => {
  for (const patch of [{ legacyUnverified: 1 }, { legacyUnverified: false }, { stageToken: null }, { adoptToken: null }, { authority: null }]) {
    const w = fixture(t)
    Object.assign(w.deps, patch)
    assert.throws(w.steps)
  }
})

test('C2 redact private setup errors before creating steps', t => {
  for (const key of ['authority', 'legacyUnverified', 'stageToken', 'readLease', 'moveLease', 'adoptToken']) {
    const w = fixture(t)
    Object.defineProperty(w.deps, key, { get() { throw Error('private detail') } })
    assert.throws(w.steps, /private delivery ports required/)
  }
})

test('C1 C3 repeated ticket after return gives only the current holder write access', async t => {
  const w = fixture(t)
  assert.equal((await w.run(false)).status, 'failed')
  assert.deepEqual(w.moves, ['new', 'old'])
  assert.deepEqual([w.staged.length, w.returned.length], [1, 1])
  w.change(w.returned[0], 'returned')
  const deny = token => assert.throws(() => w.change(token, 'late'), LeaseError)
  for (const old of ['ticket', w.initial, w.staged[0].value]) deny(old)
  assert.equal((await w.run()).status, 'concluded')
  assert.deepEqual(w.staged.map(s => s.id), ['recipient', 'recipient'])
  assert.equal(new Set([w.initial, 'ticket', w.returned[0], ...w.staged.map(s => s.value)]).size, 5)
  for (const old of ['ticket', w.initial, w.staged[0].value, w.returned[0]]) deny(old)
  w.change(w.staged[1].value, 'current')
  assert.deepEqual(w.stops, ['ticket'])
  w.redacted()
})

test('C1 C2 pin the opening even if the host reuses the response object', async t => {
  const w = fixture(t)
  const read = w.deps.readReply
  w.deps.readReply = () => { w.opened.sessionId = 'other'; return read() }
  assert.equal((await w.run()).status, 'concluded')
  assert.equal(w.staged[0]?.id, 'recipient')
})

for (const kind of ['invalid session', 'refused', 'ambiguous', 'missing reply', 'exception', 'timeout', 'blocked timer']) {
  test('C2 preserve owner before CAS on ' + kind, async t => {
    const w = fixture(t)
    let finish
    if (kind === 'invalid session') w.opened.sessionId = ' '
    const stage = w.deps.stageToken
    w.deps.stageToken = (id, secret) => {
      stage(id, secret)
      if (kind === 'blocked timer') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
      if (kind === 'exception') throw Error(secret)
      if (kind === 'timeout') return new Promise(resolve => { finish = resolve })
      return { refused: false, ambiguous: 'true', 'invalid session': true, 'blocked timer': true }[kind]
    }
    assert.equal((await w.run()).status, 'failed')
    if (finish) { finish(true); await new Promise(resolve => setImmediate(resolve)) }
    assert.equal(w.staged.length, kind === 'invalid session' ? 0 : 1)
    assert.deepEqual([w.moves, w.returned, w.stops], [[], [], []])
    w.change(w.initial, 'retained')
    if (w.staged.length) assert.throws(() => w.change(w.staged[0].value, 'late'), LeaseError)
    w.redacted()
  })
}

for (const port of ['readLease', 'readAccessor', 'moveLease', 'adoptToken']) {
  test('C2 C3 redact private errors and recover after a lost reply from ' + port, async t => {
    const w = fixture(t)
    const original = w.deps[port]
    if (port === 'readAccessor') w.deps.readLease = () => ({ current: 'old', get token() { throw Error(w.initial) } })
    else w.deps[port] = (...args) => {
      const result = original(...args)
      if (port === 'adoptToken') throw Error(args[0])
      w.deps[port] = original
      throw Error(w.lease().token)
    }
    assert.equal((await w.run(false)).status, 'failed')
    assert.equal(w.lease().current, 'old')
    assert.deepEqual(w.stops, [])
    if (port === 'moveLease') assert.equal(w.staged.length, 1)
    if (port === 'adoptToken') assert.ok(w.returned.length > 1 && new Set(w.returned).size === 1)
    w.change(port.startsWith('read') ? w.initial : w.returned.at(-1), 'recovered')
    w.redacted()
  })
}

test('C2 never stage against a vacant holder or an observable ticket grant', async t => {
  for (const old of [null, {}, { current: 'old', token: 'ticket' }]) {
    const w = fixture(t)
    w.deps.readLease = () => old
    assert.equal((await w.run()).status, 'failed')
    assert.deepEqual([w.staged, w.moves, w.returned, w.stops], [[], [], [], []])
    w.change(w.initial, 'retained')
  }
})

test('C2 C3 staging does not grant writes, and a new try stages a fresh value', async t => {
  const w = fixture(t)
  const stage = w.deps.stageToken
  let denied = 0
  w.deps.stageToken = (session, secret) => {
    stage(session, secret)
    assert.throws(() => w.change(secret, 'early'), LeaseError)
    return ++denied === 2
  }
  assert.equal((await w.run()).status, 'failed')
  assert.equal((await w.run()).status, 'concluded')
  assert.equal(denied, 2)
  assert.ok(w.staged[0].value !== w.staged[1].value)
  assert.throws(() => w.change(w.staged[0].value, 'discarded'), LeaseError)
  w.change(w.staged[1].value, 'accepted')
  w.redacted()
})

for (const reuse of ['response', 'expected']) test('C3 preserve a third holder with reused ' + reuse, async t => {
  const w = fixture(t)
  const { readLease, moveLease } = w.deps
  const response = {}
  if (reuse === 'response') w.deps.readLease = () => Object.assign(response, readLease())
  w.deps.moveLease = (next, expected) => {
    moveLease(next, expected)
    if (next.current === 'new') moveLease({ current: 'third', token: 'separate' }, readLease())
    if (reuse === 'expected') Object.assign(expected, readLease())
  }
  assert.equal((await w.run(false)).status, 'failed')
  assert.deepEqual([w.moves, w.returned], [['new', 'third'], []])
  w.change('separate', 'preserved')
})
