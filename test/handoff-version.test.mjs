import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { writeJsonAtomic } from '../src/atomic.mjs'
import { autoHandoffSteps, runHandoff } from '../src/handoff.mjs'
import {
  changeTasks, claimCoordinator, currentLease, LeaseError, statePaths, withStateLock
} from '../src/coordinator.mjs'

const add = (id, priority) => ({ action: 'add', item: { id, priority } })
const close = note => ({ action: 'close', ids: ['A'], note })
const read = file => readFileSync(file, 'utf8')
const json = file => JSON.parse(read(file))

function world(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tm190-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const p = statePaths(dir)
  const { token: initial } = claimCoordinator(dir, 'old')
  const lease = () => currentLease(dir)
  let time = 100
  const change = (token, op) => changeTasks(dir, op, { token, now: () => new Date(time).toISOString() })
  change(initial, add('A', 'P1'))
  change(initial, add('B', 'P2'))
  const tasks = () => json(p.pointers).items
  const events = () => read(p.log).trim().split('\n').map(s => JSON.parse(s))
  // Fixture policy for ready tasks. Read actual files independently of the handoff verdict.
  const facts = () => {
    const open = tasks().filter(i => i.status !== 'concluida')
    const next = open.filter(i => !i.status || i.status === 'pronta').sort((a, b) => a.priority.localeCompare(b.priority))[0]
    return { lastSeq: events().at(-1).seq, openTasks: open.map(i => i.id), nextAction: next ? 'start ' + next.id : 'wait' }
  }
  const protectedData = () => [p.log, p.snapshot, p.pointers, p.availability].map(read)
  const denied = token => {
    const before = protectedData()
    assert.throws(() => change(token, close('late')), LeaseError)
    assert.deepEqual(protectedData(), before)
  }
  const swaps = [], stops = [], adopted = [], cuts = []
  const same = (a, b) => a.current === b.current && a.token === b.token
  function run(to, hooks = {}) {
    const id = 'handoff-' + to
    let prepared, ack, verified = false, trial = false, movedAt
    const deps = {
      legacyUnverified: true, stageToken: async () => true,
      now: () => time,
      sleep: async ms => { time += ms },
      readState: async () => {
        prepared = lease()
        return facts()
      },
      openSession: async ({ prompt }) => {
        ack = JSON.parse(prompt.split('\n').find(s => s.startsWith('State: ')).slice(7))
        return { sessionId: to }
      },
      sendMessage: async () => {},
      readReply: async () => {
        if (!trial) return {
          at: time, ack: hooks.wrong ? { ...ack, handoffId: 'other' } : ack,
          tick: { registered: true, own: true, firedAt: time }
        }
        const cycle = hooks.cycle ? hooks.cycle(movedAt, time) : { at: time, ok: true }
        return { at: time, cycle }
      },
      readLease: async () => {
        if (verified && !trial && hooks.beforeRead) {
          cuts.push(verified)
          const fn = hooks.beforeRead
          delete hooks.beforeRead
          await fn()
        }
        return lease()
      },
      moveLease: async (next, expected) => {
        const forward = next.current === to
        if (forward && hooks.beforeLock) {
          cuts.push(verified)
          await hooks.beforeLock()
        }
        withStateLock(dir, () => {
          const actual = lease()
          if (!same(actual, expected)) throw Error('lost CAS')
          if (forward) {
            const { handoffId, ...brief } = ack
            swaps.push({ to, verified, handoffId, brief, atSwap: facts(), sameGrant: same(actual, prepared) })
            trial = true
            movedAt = time
          }
          writeJsonAtomic(p.availability, { ...json(p.availability), coordinator: next })
        })
      },
      adoptToken: async token => { adopted.push(token) },
      stopOld: async () => { stops.push(to) }
    }
    const args = { id, from: 'old', to }
    return runHandoff({
      ...args, reason: 'fixture',
      emit: e => { if (e.type === 'handoff_step' && e.phase === 'verify' && e.status === 'done') verified = true },
      steps: autoHandoffSteps({ ...args, deps, trialMs: 4, pollMs: 3, stallMs: 2, maxNudges: 0 })
    })
  }
  return { initial, lease, change, tasks, events, denied, swaps, stops, adopted, cuts, run }
}

test('Stable: acknowledged state matches at transfer and the former writer is fenced', async t => {
  const w = world(t)
  assert.equal((await w.run('one')).status, 'concluded')
  const fact = { lastSeq: 2, openTasks: ['A', 'B'], nextAction: 'start A' }
  assert.deepEqual(w.swaps, [{ to: 'one', verified: true, handoffId: 'handoff-one', brief: fact, atSwap: fact, sameGrant: true }])
  assert.deepEqual(w.stops, ['one'])
  w.denied(w.initial)
  w.change(w.lease().token, close('fresh'))
  assert.equal(w.tasks()[0].evidence, 'fresh')
})

for (const cut of ['beforeRead', 'beforeLock']) {
  test('Append: stale brief still concludes at ' + cut, async t => {
    const w = world(t)
    const result = await w.run('one', { [cut]: () => w.change(w.initial, add('C', 'P0')) })
    assert.deepEqual(w.cuts, [true])
    assert.equal(result.status, 'concluded')
    const [s] = w.swaps
    assert.ok(s.verified && s.sameGrant)
    assert.deepEqual(s.brief, { lastSeq: 2, openTasks: ['A', 'B'], nextAction: 'start A' })
    assert.deepEqual(s.atSwap, { lastSeq: 3, openTasks: ['A', 'B', 'C'], nextAction: 'start C' })
    assert.equal(w.lease().current, 'one')
  })
}

test('Priority: even a matching sequence can hide a changed decision', async t => {
  const w = world(t)
  const before = w.events()
  const r = await w.run('one', { beforeLock: () => w.change(w.initial, add('B', 'P0')) })
  assert.equal(r.status, 'concluded')
  assert.deepEqual(w.cuts, [true])
  assert.deepEqual(w.events(), before)
  const [s] = w.swaps
  assert.ok(s.verified && s.sameGrant)
  assert.equal(s.brief.nextAction, 'start A')
  assert.deepEqual(s.atSwap, { ...s.brief, nextAction: 'start B' })
})

for (const [first, winner] of [['one', 'two'], ['two', 'one']]) {
  test('Contenders: only ' + winner + ' wins the shared grant', async t => {
    const w = world(t)
    let second
    const r = await w.run(first, { beforeLock: async () => { second = await w.run(winner) } })
    assert.deepEqual(w.cuts, [true])
    assert.equal(second.status, 'concluded')
    assert.deepEqual([r.status, r.phase], ['failed', 'switch'])
    assert.match(r.error, /lost CAS/)
    assert.equal(w.lease().current, winner)
    assert.ok(w.lease().token)
    w.denied('handoff-' + winner)
    assert.deepEqual(w.swaps.map(s => s.to), [winner])
    assert.deepEqual(w.stops, [winner])
    assert.deepEqual(w.adopted, [])
    w.denied('handoff-' + first)
  })
}

test('Rollback: keep trial work, reject late writes under both retired grants', async t => {
  const w = world(t)
  const r = await w.run('one', { cycle: at => {
    w.change(w.lease().token, add('C', 'P0'))
    return { at, ok: false }
  } })
  assert.deepEqual([r.status, r.phase, w.lease().current], ['failed', 'switch', 'old'])
  assert.match(r.error, /cycle reported errors/)
  assert.deepEqual(w.stops, [])
  assert.deepEqual(w.adopted, [w.lease().token])
  w.denied('handoff-one')
  w.denied(w.initial)
  w.change(w.adopted[0], close('returned'))
  assert.deepEqual(w.tasks().map(i => i.id), ['A', 'B', 'C'])
  assert.equal(w.tasks()[0].evidence, 'returned')
})

test('Regrant: the token comparison stops a pending CAS even when the name matches', async t => {
  const w = world(t)
  let nested
  const r = await w.run('one', { beforeLock: async () => {
    nested = await w.run('two', { cycle: at => ({ at, ok: false }) })
  } })
  assert.deepEqual(w.cuts, [true])
  assert.equal(nested.status, 'failed')
  assert.equal(r.status, 'failed')
  assert.match(r.error, /lost CAS/)
  assert.deepEqual(w.swaps.map(s => s.to), ['two'])
  assert.equal(w.adopted.length, 1)
  assert.deepEqual(w.lease(), { current: 'old', token: w.adopted[0] })
  assert.deepEqual(w.stops, [])
})

test("Regrant: a waiting switch can borrow the same holder's new grant", async t => {
  const w = world(t)
  let nested
  const r = await w.run('one', { beforeRead: async () => {
    nested = await w.run('two', { cycle: at => ({ at, ok: false }) })
  } })
  assert.deepEqual(w.cuts, [true])
  assert.equal(nested.status, 'failed')
  assert.equal(w.adopted.length, 1)
  assert.notEqual(w.adopted[0], w.initial)
  assert.equal(r.status, 'concluded')
  assert.deepEqual(w.swaps.map(s => [s.to, s.verified, s.sameGrant]), [['two', true, true], ['one', true, false]])
  assert.equal(w.lease().current, 'one')
  w.denied(w.adopted[0])
})

test('Replies: wrong handoff ID fails verification and an old cycle times out', async t => {
  const w = world(t)
  const a = await w.run('one', { wrong: true })
  assert.deepEqual([a.status, a.phase, w.swaps.length], ['failed', 'verify', 0])
  assert.match(a.error, /handoffId/)
  const b = await w.run('two', { cycle: at => ({ at: at - 1, ok: true }) })
  assert.deepEqual([b.status, b.phase, w.lease().current], ['failed', 'switch', 'old'])
  assert.match(b.error, /no cycle/)
  assert.deepEqual(w.stops, [])
})

test('Replies: success after the trial deadline wins over timeout', async t => {
  const w = world(t)
  const polls = []
  const r = await w.run('one', { cycle: (at, now) => {
    polls.push(now - at)
    return now - at >= 4 ? { at: now, ok: true } : null
  } })
  assert.deepEqual(polls, [0, 3, 6])
  assert.equal(r.status, 'concluded')
})

test('Worker: a valid holder can submit evidence from a superseded dispatch', async t => {
  const w = world(t)
  const start = (token, operationId) => w.change(token, { action: 'start', ids: ['A'], harness: 'fake', operationId })
  start(w.initial, 'first')
  const delayed = close('first result')
  assert.equal((await w.run('one')).status, 'concluded')
  const token = w.lease().token
  start(token, 'second')
  w.denied(w.initial)
  w.change(token, delayed)
  const dispatches = w.events().filter(e => e.type === 'task_dispatched')
  assert.deepEqual(dispatches.map(e => e.startIntentV1), ['first', 'second'])
  assert.deepEqual([w.tasks()[0].status, w.tasks()[0].evidence], ['concluida', 'first result'])
  assert.equal(w.events().at(-1).type, 'task_completed')
})
