import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { takeoverChecklist } from '../src/loop-health.mjs'
import { stepOuterLoopDriver } from '../src/loop-driver.mjs'
import { bootstrap } from '../src/bootstrap.mjs'

const now = 1798934400000
const ids = ['job_shop', 'proactive_horizon', 'bug_hunt', 'planning_rituals', 'self_improve', 'reporting', 'self_reflection']
const steps = ['bootstrap', 'goals', 'changes', 'next', 'plan', 'verify']
function sample(role = 'worker') {
  const bound = { project: 'P', core: 'a'.repeat(40), target: 'b'.repeat(40), policy: 'v1', profile: 'env', actor: 'A', role,
    goal: 'entry', cut: 'C', grant: 'G', cursor: 'E', task: 'T', attempt: 'B', candidate: 'R', operation: 'Q' }
  const receipt = (type, ago) => ({ type, project: 'P', grant: 'G', operation: 'Q', cut: 'C', at: now - ago, source: 'monitor', ref: type })
  return { bound, current: { ...bound }, now, readAt: now - 1, trusted: true, access: 'managed', clean: true, compatible: true,
    tools: { git: true, node: 20, network: true, enabled: true, account: true },
    isolated: true, store: 'P', events: 'contiguous', projection: 'matched', pages: 'complete', expires: now + 5000,
    work: { task: 'T', attempt: 'B', actor: 'A', role, project: 'P', grant: 'G', cut: 'C', status: 'active', scope: 'docs', channel: 'case', reserved: 'B',
      overlaps: 0, unmet: 0, p0Conflicts: 0, author: 'X', candidate: 'R', delivery: 'open' },
    pool: { at: now - 10, remaining: 6, cost: 3, review: 2, recovery: 1 },
    cases: [{ id: 'T', owner: 'A', due: now + 50, fallback: 'parent', effect: 'none' }],
    host: { durable: true, providers: 1, missed: 0, enabled: [...ids],
      schedule: { ...receipt('schedule', 50), instances: 1, state: 'observed' },
      watcher: { ...receipt('watcher', 50), instances: 1, state: 'observed' },
      tick: { ...receipt('tick', 40), external: true, count: 1 },
      cycle: { ...receipt('cycle', 10), count: 1, overlaps: 0, result: 'verified', inputs: 2 },
      observer: { ...receipt('observer', 3), survives: true, consumer: 'desk', next: now + 20 },
      loops: ids.map(id => ({ ...receipt(id, 5), eligible: true, state: 'on_time', result: 'verified', trigger: 'host' })) } }
}
function check(f, role, action, reason, wake = 'unknown', gap = null) {
  const before = structuredClone(f)
  const d = bootstrap(f)
  assert.deepEqual([d.role, d.allowedNow, d.reason, d.wake, d.gap, d.effects], [role, action, reason, wake, gap, []])
  assert.deepEqual(f, before)
  assert.deepEqual(bootstrap(f), d)
  return d
}
const resume = f => check(f, 'worker', 'resume', null)
const supervised = f => check(f, 'coordinator', 'check', null, 'verified')
function refuse(changes, reason, action = 'inspect') {
  for (const delta of changes) check({ ...sample(), ...delta }, 'observer', action, reason)
  resume(sample())
}

test('F01 C1 binding', () => refuse([{ trusted: false }, { bound: null }, { current: {} }], 'binding', 'wait'))
test('F02 C1 checkout', () => {
  refuse([{ clean: false }, { compatible: false }], 'checkout')
  for (const k of ['project', 'core', 'target', 'profile', 'policy'])
    refuse([{ current: { ...sample().current, [k]: 'foreign' } }], 'binding', 'wait')
})
test('F03 C1 tools and connector-only entry in fresh processes', () => {
  refuse([null, { node: 18 }, { git: false }, { network: false }].map(tools => ({ tools })), 'tools')
  const run = f => {
    const code = "import {bootstrap} from './src/bootstrap.mjs';console.log(JSON.stringify(bootstrap(JSON.parse(process.argv[1]))))"
    const flag = process.allowedNodeEnvironmentFlags.has('--permission') ? '--permission' : '--experimental-permission'
    const p = spawnSync(process.execPath, [flag, '--allow-fs-read=.', '--input-type=module', '-e', code, JSON.stringify(f)],
      { encoding: 'utf8', env: {}, timeout: 10000 })
    assert.equal(p.status, 0, p.stderr)
    return JSON.parse(p.stdout)
  }
  const local = sample()
  const connector = ({ bound, current, now, readAt, cases, trusted, work }) =>
    ({ bound, current, now, readAt, cases, trusted, work, access: 'repository' })
  const remote = connector(local)
  assert.deepEqual(run(remote), check(remote, 'observer', 'inspect', 'local-evidence'))
  assert.deepEqual(run(local), resume(local))
  assert.deepEqual(run(remote), run({ ...local, access: 'repository' }))
  assert.deepEqual(run(local), run({ ...remote, ...Object.fromEntries(Object.entries(local).reverse()) }))
})
test('F04 C1 account', () => refuse(['enabled', 'account'].map(k => ({ tools: { ...sample().tools, [k]: false } })), 'access'))
test('F05 C1/C2 first visit, linked prefix and foreign cursor', () => {
  const f = sample()
  assert.equal(resume(f).restart, 'bootstrap')
  f.history = steps.map((stage, i) => ({ stage, previous: steps[i - 1] ?? null, id: stage, bound: { ...f.bound } }))
  assert.equal(resume(f).restart, 'recheck')
  f.history[2].bound.cursor = 'foreign'
  assert.equal(resume(f).restart, 'changes')
  f.history[1].previous = 'gap'
  assert.equal(resume(f).restart, 'goals')
  refuse([{ pages: 'partial' }], 'rebuild')
})
test('F06 C2 store', () => refuse([{ store: 'other' }, { store: null }, { expires: now }], 'grant'))
test('F07 C2 isolated reader', () => {
  let writes = 0
  const d = check({ ...sample(), isolated: false, secret: 'private-path' }, 'observer', 'inspect', 'isolation')
  assert.doesNotMatch(JSON.stringify(d), /private-path/)
  bootstrap({ ...sample(), access: 'inspect', heartbeat: () => writes++, watch: () => writes++ })
  assert.equal(writes, 0)
  refuse([{ access: 'inspect' }], 'local-evidence')
})
test('F08 C2 integrity', () => refuse([{ events: 'torn' }, { events: 'duplicate' }, { projection: 'stale' }], 'rebuild'))
test('F09 C2 drift', () => {
  for (const k of ['grant', 'cursor', 'attempt', 'cut', 'candidate', 'operation'])
    refuse([{ current: { ...sample().current, [k]: 'changed' } }], 'revalidate')
  refuse([{ exit: 3 }, { readAt: now + 1 }], 'revalidate')
})
const work = changes => changes.map(delta => ({ work: { ...sample().work, ...delta } }))
test('F10 C2 delivery', () => refuse(work(['merged', 'partial', 'unknown'].map(delivery => ({ delivery }))), 'reconcile'))
test('F11 C2 assignment', () => {
  refuse(work([{ overlaps: 1 }, { reserved: null }, { actor: 'other' }, { attempt: 'old' }, { channel: '' }]), 'assignment')
  const f = sample('reviewer')
  check(f, 'reviewer', 'review', null)
  f.work.author = 'A'
  check(f, 'observer', 'inspect', 'assignment')
})
test('F12 C2 priority and capacity', () => {
  refuse(work([{ unmet: 1 }, { p0Conflicts: 1 }]), 'priority')
  refuse([null, { ...sample().pool, at: now - 60001 }, { ...sample().pool, remaining: 5 }].map(pool => ({ pool })), 'capacity')
})
test('F13 C2/C3 preserve uncertain child and missed parent across compaction', () => {
  const f = sample('coordinator')
  f.cases.push({ id: 'child', owner: 'B', due: now - 4, fallback: 'desk', effect: 'uncertain' })
  const d = check(f, 'observer', 'inspect', 'reconcile')
  assert.deepEqual(d.cases, f.cases)
  assert.deepEqual(d.missed, ['child'])
  f.cases[1].effect = 'none'
  check(f, 'observer', 'inspect', 'missed')
  f.cases[1].owner = null
  check(f, 'observer', 'inspect', 'ownership')
  supervised(sample('coordinator'))
})
function assisted(change, gap) {
  const f = sample('coordinator')
  change(f.host)
  check(f, 'coordinator', 'check', null, 'assisted', gap)
  supervised(sample('coordinator'))
}
test('F14 C3 false, thrown, timeout and late registration', async () => {
  const legacy = await takeoverChecklist({ deps: { startSchedule: () => false, startWatcher: () => false, readLoops: () => ({ now }) } })
  for (const k of ['schedule', 'watcher']) {
    for (const value of [false, legacy[k], 'throw', 'timeout', { ...sample().host[k], instances: 2 }])
      assisted(h => { h[k] = value }, k)
    assisted(h => { h[k].at = now - 2 }, k)
  }
})
test('F15 C3 duplicate, overlapping, foreign or superseded wake', () => {
  for (const delta of [{ count: 2 }, { grant: 'old' }, { project: 'other' }, { operation: 'old' }, { external: false }])
    assisted(h => Object.assign(h.tick, delta), 'tick')
  assisted(h => { h.cycle.overlaps = 1 }, 'cycle')
})
test('F16 C3 seven loop identities, held, off, missing, stale, failed and firing only', () => {
  const fired = stepOuterLoopDriver({ now }).fired
  assisted(h => { h.loops = fired }, 'coverage')
  assisted(h => { h.tick = null }, 'tick')
  for (const delta of [{ inputs: 0 }, { result: 'fired' }, { at: now + 1 }, { at: now - 60001 }])
    assisted(h => Object.assign(h.cycle, delta), 'cycle')
  for (const [i, id] of ids.entries()) {
    for (const state of ['unknown', 'no_record', 'late', 'overdue', 'offline', 'off', 'failed'])
      assisted(h => { h.loops[i].state = state }, id + ':' + state)
    for (const delta of [{ eligible: null }, { trigger: null }, { result: 'fired' }, { grant: 'old' }])
      assisted(h => Object.assign(h.loops[i], delta), id + ':unknown')
    const f = sample('coordinator')
    Object.assign(f.host.loops[i], { state: 'holding', eligible: false, result: 'wait', reason: 'idle' })
    supervised(f)
    f.host.enabled.splice(i, 1)
    f.host.loops[i].state = 'off'
    supervised(f)
  }
})
test('F17 C3 observer', () => {
  for (const delta of [{ source: 'A' }, { survives: false }, { consumer: '' }, { consumer: 'unknown' }, { next: now }])
    assisted(h => Object.assign(h.observer, delta), 'observer')
})
test('F18 C3 outage and return', () => {
  for (const delta of [{ durable: false }, { providers: 0 }, { missed: 1 }]) assisted(h => Object.assign(h, delta), 'recovery')
  const f = sample('coordinator')
  Object.assign(f.host.cycle, { result: 'wait', reason: 'no-ready-work' })
  assert.equal(supervised(f).next, now + 20)
})

test('F05/F10 remote recovery keeps known obligations and delivery disputes visible', () => {
  const f = sample()
  f.access = 'repository'
  delete f.host
  delete f.bound.grant
  delete f.current.grant
  f.work.delivery = 'merged'
  const d = check(f, 'observer', 'inspect', 'reconcile')
  assert.deepEqual(d.cases, f.cases)
  assert.deepEqual(d.refs, ['P', 'a'.repeat(40), 'b'.repeat(40), 'v1', 'entry', 'C'])
  assert.equal(d.restart, 'bootstrap')
})
test('F09/F11 wrong role, cut or grant on the active assignment', () => {
  refuse(work([{ project: 'other' }, { grant: 'retired' }, { cut: 'other' }, { role: 'coordinator' }]), 'assignment')
  const f = sample('reviewer')
  f.work.candidate = 'prior'
  check(f, 'observer', 'inspect', 'assignment')
})
test('F14/F15 a late callback must be reconciled at the host and bound to this operation', () => {
  for (const k of ['schedule', 'watcher']) {
    for (const state of ['requested', 'timeout', 'late', false]) assisted(h => { h[k].state = state }, k)
    assisted(h => { h[k].operation = 'old' }, k)
  }
  assisted(h => { h.observer.ref = h.tick.ref }, 'observer')
})
test('F13/F17 the next wake must cover the earliest outstanding check', () => {
  const f = sample('coordinator')
  f.cases.push({ id: 'child', owner: 'B', due: now + 9, fallback: 'desk', effect: 'none' })
  check(f, 'coordinator', 'check', null, 'assisted', 'observer')
  f.host.observer.next = now + 9
  supervised(f)
  f.cases[1].nextCheck = now + 1
  check(f, 'coordinator', 'check', null, 'assisted', 'observer')
  f.cases[1].nextCheck = now
  assert.deepEqual(check(f, 'observer', 'inspect', 'missed').cases, f.cases)
})
test('F02/F13 retain outstanding checks on profile drift within the same access boundary', () => {
  const f = sample()
  f.cases.push({ id: 'child', owner: 'B', due: now - 4, fallback: 'desk', effect: 'uncertain' })
  Object.assign(f.current, { profile: 'new', cut: 'new' })
  const d = check(f, 'observer', 'wait', 'binding')
  assert.deepEqual(d.cases, f.cases)
  assert.deepEqual(d.missed, ['child'])
  f.current.project = 'other'
  assert.deepEqual(check(f, 'observer', 'wait', 'binding').cases, [])
})
test('F09/F13 a different primary owner or unsuccessful probe cannot resume work', () => {
  refuse([{ cases: [{ ...sample().cases[0], owner: 'another' }] }], 'ownership')
  refuse([{ exit: 1 }], 'revalidate')
})
