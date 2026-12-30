import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { runHandoff as reloaded } from '../src/handoff.mjs?reload'
import { assertLease, autoHandoffSteps, runHandoff } from '../src/handoff.mjs'

function barrier() {
  let release
  const wait = new Promise(resolve => { release = resolve })
  return { wait, release }
}

function fixture(cut) {
  const entered = barrier(), resume = barrier()
  const args = { id: 'same', from: 'old', to: 'new' }
  const state = { lastSeq: 1, nextAction: 'wait', openTasks: [] }
  const calls = [], ports = new Map()
  let lease = { current: 'old', token: randomUUID() }, opened = 0, now = 0
  async function pause(phase, sid) {
    if (phase === cut && sid === 'A') { entered.release(); await resume.wait }
  }
  const deps = {
    legacyUnverified: true, now: () => now, sleep: async ms => { now += ms },
    readState: () => state,
    openSession: async () => {
      const sessionId = ++opened === 1 ? 'A' : 'B'
      calls.push('open ' + sessionId)
      await pause('open', sessionId)
      return { sessionId }
    },
    readReply: async sid => {
      const phase = lease.current === 'old' ? 'verify' : 'trial'
      calls.push(phase + ' ' + sid)
      await pause(phase, sid)
      now++
      return { at: now, ack: { ...state, handoffId: sid === 'A' ? args.id : 'incorrect' },
        tick: { registered: true, own: true, firedAt: now }, cycle: { at: now, ok: true } }
    },
    stageToken: (sid, value) => { ports.set(sid, value); return true },
    readLease: () => ({ ...lease }), adoptToken: () => {},
    moveLease(next, before) {
      if (before.token !== lease.token) throw Error('lost CAS')
      calls.push('move')
      lease = next
    },
    stopOld: () => { calls.push('stop') }
  }
  const steps = autoHandoffSteps({ ...args, deps, maxNudges: 0, readMs: 2000 })
  const run = (options, runner = runHandoff) => runner({ ...args, steps, emit: () => {}, ...options })
  function check() {
    assert.deepEqual(calls, ['open A', 'verify A', 'move', 'trial A', 'stop'])
    if (lease.token !== args.id) {
      assert.deepEqual([...ports.keys()], ['A'])
      assertLease(lease, ports.get('A'))
      assert.throws(() => assertLease(lease, ports.get('B')))
    }
  }
  return { args, run, steps, entered, resume, check, deps, calls }
}

for (const cut of ['open', 'verify', 'trial']) for (const copy of [false, true, 'reload']) {
  test('C1 C2 concurrent retry during ' + cut + ', copy ' + copy, async () => {
    const w = fixture(cut), effects = []
    const first = w.run()
    await w.entered.wait
    const other = copy === true ? { ...w.steps } : w.steps
    const second = await w.run({ steps: other, emit: () => effects.push('event'),
      record: async () => { effects.push('camera'); return { stop: async () => 'clip' } } }, copy === 'reload' ? reloaded : runHandoff)
    w.resume.release()
    const result = await first
    w.check()
    assert.deepEqual([result.status, result.sessionId, second.status], ['concluded', 'A', 'failed'])
    assert.deepEqual(effects, [])
  })
}

test('C3 independent adapters can progress while a shared resume is refused', async () => {
  const a = fixture('verify'), b = fixture()
  const pending = a.run()
  await a.entered.wait
  const other = await b.run()
  const blocked = await a.run({ resumeAt: 'switch' })
  a.resume.release()
  assert.deepEqual([other.status, blocked.status, (await pending).status], ['concluded', 'failed', 'concluded'])
  a.check()
  b.check()
})

test('C3 release after a throwing observer and resume the verified opening', async () => {
  const w = fixture()
  await assert.rejects(w.run({ emit: e => {
    if (e.phase === 'verify' && e.status === 'done') throw Error('observer')
  } }), /observer/)
  const options = Object.create({ get resumeAt() { return 'switch' } })
  const result = await runHandoff(Object.assign(options, w.args, { steps: w.steps, emit: () => {} }))
  assert.deepEqual([result.status, result.sessionId], ['concluded', 'A'])
  w.check()
})

test('C2 C3 interrupted retry invalidates the previous opening', async () => {
  const w = fixture()
  await assert.rejects(w.run({ emit: e => {
    if (e.phase === 'verify' && e.status === 'done') throw Error('interrupt')
  } }), /interrupt/)
  w.deps.readState = () => { throw Error('unavailable') }
  assert.equal((await w.run()).phase, 'prepare')
  assert.equal((await w.run({ resumeAt: 'switch' })).status, 'failed')
  assert.deepEqual(w.calls, ['open A', 'verify A'])
})

test('C3 a fresh run can reuse steps after failed verification', async () => {
  const w = fixture()
  const open = w.deps.openSession
  w.deps.openSession = () => ({ sessionId: 'B' })
  assert.equal((await w.run()).phase, 'verify')
  w.deps.openSession = open
  assert.equal((await w.run()).sessionId, 'A')
})
