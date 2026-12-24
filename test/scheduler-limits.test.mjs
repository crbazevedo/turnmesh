import test from 'node:test'
import assert from 'node:assert/strict'
import { depsDone, nextWakeup, planTick, stepOnEvent } from '../src/scheduler.mjs'

const now = Date.parse('2026-12-24T01:00:00Z')
const iso = (min) => new Date(now + min * 60000).toISOString()
const open = { available: true, chunkPolicy: 'L', window5h: { estimatedPct: 10 } }
const spent = { available: false, chunkPolicy: 'none', resetAt: iso(0.5) }
const ready = (id, extra) => ({ id, title: id, kind: 'code', effort: 'S', status: 'pronta', ...extra })
const config = { harnesses: ['a', 'b'], capacity: { a: 2, b: 1 }, wip: 4 }
const sent = (r) => r.emitted.filter((e) => e.type === 'task_dispatched').map((e) => [e.taskId, e.harness])

test('a harness found out of quota gets no work in the same tick', () => {
  const failed = ready('x', { status: 'falhou', harness: 'a', homeHarness: 'a', block: 'You hit your 5-hour limit' })
  const budgets = { a: open, b: open }
  assert.deepEqual(sent(planTick({ tasks: [failed, ready('y')] }, config, { now, budgets })), [['x', 'b']])
  assert.deepEqual(sent(planTick({ tasks: [failed, ready('y')] }, { ...config, harnesses: ['a'] }, { now, budgets })), [])
  assert.equal(budgets.a.available, true, 'the caller\'s budgets are not changed')
})

test('stepOnEvent recognises an outage in the failure it is given', () => {
  const state = { tasks: [ready('x', { status: 'em_curso', harness: 'a', block: 'old' }), ready('y')] }
  for (const why of [{ reason: 'You hit your 5-hour limit' }, { error: 'rate limit' }, { reason: 'exit code 1', error: '429 too many requests' }]) {
    const r = stepOnEvent(state, { type: 'task_failed', taskId: 'x', ...why }, { ...config, harnesses: ['a'] }, { now, budgets: { a: open } })
    assert.deepEqual(sent(r), [])
    assert.ok(r.emitted.some((e) => e.type === 'harness_unavailable' && e.harness === 'a'))
  }
})

test('a known reset is kept instead of a guess', () => {
  const failed = ready('x', { status: 'falhou', harness: 'a', block: 'You hit your 5-hour limit' })
  const until = (a) => planTick({ tasks: [failed] }, config, { now, budgets: { a } }).emitted.find((e) => e.type === 'harness_unavailable').until
  assert.deepEqual([until({ ...spent, resetAt: iso(180) }), until({ ...spent, resetAt: iso(5) }), until({ ...spent, resetAt: iso(-5) }), until(open)], [iso(180), iso(5), iso(15), iso(15)])
})

test('a task that cannot start yet is not split either', () => {
  const parts = { effort: 'L', subtasks: [{ suffix: 'p1', effort: 'S', dependsOn: [] }, { suffix: 'p2', effort: 'S', dependsOn: [] }] }
  const run = (extra) => planTick({ tasks: [ready('d', { status: 'arquivada' }), ready('y', { ...parts, ...extra })] }, config, { now, budgets: { a: { ...open, chunkPolicy: 'S' } } }).splits
  assert.deepEqual([run({ dependsOn: ['d'] }), run({ nextRetryAt: iso(5) }), run({})], [0, 0, 1])
})

test('only finished work unblocks a dependent task', () => {
  const met = (...tasks) => depsDone({ dependsOn: ['d'] }, new Map(tasks.map((t) => [t.id, t])))
  const split = { id: 'd', status: 'arquivada', chunks: ['d1', 'd2'] }
  assert.equal(met({ id: 'd', status: 'concluida' }), true)
  assert.equal(met({ id: 'd', status: 'arquivada' }), false, 'cancelled')
  assert.equal(met(), false, 'missing')
  assert.equal(met(split, { id: 'd1', status: 'concluida' }, { id: 'd2', status: 'pronta' }), false, 'a part is open')
  assert.equal(met(split, { id: 'd1', status: 'concluida' }, { id: 'd2', status: 'concluida' }), true)
  assert.equal(met({ ...split, chunks: ['d'] }), false, 'a cycle ends')
  const state = { tasks: [ready('d', { status: 'em_curso' }), ready('y', { dependsOn: ['d'] })] }
  assert.deepEqual(sent(stepOnEvent(state, { type: 'task_cancelled', taskId: 'd' }, config, { now, budgets: { a: open, b: open } })), [])
})

test('a task split in this tick does not unblock its dependents yet', () => {
  const small = { ...open, chunkPolicy: 'S' }
  const r = planTick({ tasks: [ready('d', { effort: 'L' }), ready('y', { dependsOn: ['d'] })] }, config, { now, budgets: { a: small, b: small } })
  assert.equal(r.splits, 1)
  assert.deepEqual(sent(r).map(([id]) => id), ['d--spec'])
})

test('nextWakeup waits when no harness can take the ready work', () => {
  const wake = (tasks, budgets, extra) => { const w = nextWakeup({ tasks }, { ...config, ...extra }, { now, budgets }); return [w.reason, w.delayMs] }
  assert.deepEqual(wake([ready('x')], { a: spent, b: spent }), ['quota_reset:a', 30000])
  assert.deepEqual(wake([ready('x')], { a: { ...spent, resetAt: iso(-5) }, b: { ...spent, resetAt: null, cooldownUntil: iso(-1) } }), ['watchdog', 60000])
  assert.deepEqual(wake([ready('x', { nextRetryAt: iso(-1) })], { a: { ...spent, resetAt: null } }), ['watchdog', 60000])
  assert.deepEqual(wake([ready('x')], { a: open }, { wip: 0 }), ['watchdog', 60000])
  assert.deepEqual(wake([ready('x')], { a: spent, b: open }), ['ready_task', 0])
  const busy = [ready('r', { status: 'em_curso', harness: 'a' }), ready('x')]
  assert.deepEqual([wake(busy, { a: open, b: open }), wake(busy, { a: open, b: open }, { schedulerMode: 'batch_turn' })], [['ready_task', 0], ['watchdog', 60000]])
  assert.deepEqual(wake([ready('x', { nextRetryAt: iso(-1) })], { a: open }), ['ready_task', 0])
  assert.deepEqual(wake([ready('x', { effort: 'L' })], { a: { ...open, chunkPolicy: 'S' } }), ['ready_task', 0], 'it can be split')
  assert.equal(nextWakeup({ tasks: [ready('x')] }, {}, { now, budgets: { a: open } }).reason, 'watchdog', 'a tick with no harnesses configured starts nothing')
})
