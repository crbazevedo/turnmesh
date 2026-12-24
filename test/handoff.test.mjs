import test from 'node:test'
import assert from 'node:assert/strict'
import { assertLease, forecastOutage, forecastWindow, guardStep, HANDOFF_PHASES, projectHandoff, rankSuccessors, runHandoff, verifyAck } from '../src/handoff.mjs'

const MIN = 60000
const now = 1_000 * MIN
const s = (minAgo, usedPct, resetIn = 180) => ({ at: now - minAgo * MIN, usedPct, resetsAt: resetIn === null ? null : now + resetIn * MIN })

test('forecast is due when the burn rate exhausts quota within the lead time', () => {
  const f = forecastWindow([s(20, 40), s(10, 60), s(0, 80)], { now })
  assert.deepEqual([f.due, f.minutesLeft], [true, 10])
  assert.equal(forecastWindow([s(60, 40), s(0, 50)], { now }).due, false)
  assert.equal(forecastWindow([s(20, 40, 5), s(0, 80, 5)], { now }).due, false, 'reset arrives first')
})

test('high usage alone is enough, unless the reset is minutes away', () => {
  assert.equal(forecastWindow([s(0, 95)], { now }).due, true)
  assert.equal(forecastWindow([s(0, 95, 10)], { now }).due, false)
  assert.equal(forecastWindow([s(0, 95, null)], { now }).due, true)
})

test('stale, expired or absent samples are unmeasured, never a guess', () => {
  for (const rows of [[], [s(30, 95)], [s(5, 95, -1)], [{ at: now, usedPct: null }], [{ at: now, usedPct: 140 }]]) {
    const f = forecastWindow(rows, { now })
    assert.deepEqual([f.measured, f.due, f.usedPct], [false, false, null])
  }
})

test('a drop in usage starts a new window for the burn rate', () => {
  assert.equal(forecastWindow([s(30, 90), s(10, 2), s(0, 4)], { now }).minutesLeft, 480)
})

test('a reset is detected from its time even when usage is already higher', () => {
  assert.equal(forecastWindow([s(60, 48, -20), s(10, 50), s(0, 80)], { now }).due, true)
})

test('any window can trigger, and one unread window leaves headroom unknown', () => {
  const f = forecastOutage({ '5h': [s(0, 10)], weekly: [s(0, 97)] }, { now })
  assert.deepEqual([f.due, f.window, f.headroomPct], [true, 'weekly', 3])
  assert.equal(forecastOutage({ '5h': [s(0, 10)], weekly: [] }, { now }).headroomPct, null)
  assert.equal(forecastOutage({}, { now }).measured, false)
})

test('successor ranking: most measured headroom, then unmeasured, then manual', () => {
  const c = (harness, over) => ({ harness, enabled: true, available: true, start: 'auto', headroomPct: null, ...over })
  const res = rankSuccessors([
    c('claude'), c('a', { headroomPct: 40 }), c('b', { headroomPct: 70 }), c('u', { priority: 1 }), c('m', { start: 'manual', headroomPct: 99 }),
    c('spent', { headroomPct: 0 }), c('codex', { enabled: false, headroomPct: 100 }), c('out', { available: false }), c('muse', { start: 'none' })
  ], { from: 'claude' })
  assert.deepEqual(res.ranked.map((r) => r.harness), ['b', 'a', 'u', 'm'])
  assert.deepEqual(Object.fromEntries(res.excluded.map((e) => [e.harness, e.reason])), { claude: 'current_coordinator', spent: 'low_quota', codex: 'disabled', out: 'unavailable', muse: 'cannot_coordinate' })
})

test('one nearly spent window excludes a successor even if another is unread', () => {
  const f = forecastOutage({ '5h': [s(0, 99)], weekly: [] }, { now })
  assert.deepEqual([f.headroomPct, f.headroomCeilingPct], [null, 1])
  assert.deepEqual(rankSuccessors([{ ...f, harness: 'b', enabled: true, available: true, start: 'auto' }], { from: 'a' }).excluded, [{ harness: 'b', reason: 'low_quota' }])
})

const expected = { handoffId: 'H1', lastSeq: 7, nextAction: 'dispatch_ready', openTasks: ['T2', 'T1'] }
test('ack must match every fact', () => {
  assert.equal(verifyAck({ ...expected, openTasks: ['T1', 'T2'] }, expected).ok, true)
  for (const bad of [null, {}, { ...expected, lastSeq: '7' }, { ...expected, openTasks: ['T1'] }, { ...expected, handoffId: 'H0' }]) assert.equal(verifyAck(bad, expected).ok, false)
})

test('lease fences the previous holder', () => {
  assert.doesNotThrow(() => assertLease({ current: 'claude' }, undefined))
  assert.doesNotThrow(() => assertLease({ current: 'grok', token: 'H1' }, 'H1'))
  assert.throws(() => assertLease({ current: 'grok', token: 'H1' }, undefined), /lease held by grok/)
})

function harness(over = {}) {
  const events = []
  const ran = []
  const steps = Object.fromEntries(HANDOFF_PHASES.map((p) => [p, async () => { ran.push(p); return p === 'start' ? { sessionId: 'S1', resume: 'open S1' } : {} }]))
  return { events, ran, args: { id: 'H1', from: 'claude', to: 'grok', reason: 'quota', emit: (e) => events.push({ at: String(events.length), ...e }), steps: { ...steps, ...over } } }
}

test('a clean run ends concluded with the session to open', async () => {
  const h = harness()
  assert.equal((await runHandoff(h.args)).status, 'concluded')
  const p = projectHandoff(h.events)
  assert.deepEqual([p.status, p.pct, p.sessionId, p.resume, h.ran], ['concluded', 100, 'S1', 'open S1', [...HANDOFF_PHASES]])
})

test('a failure before the switch never moves the lease', async () => {
  const h = harness({ verify: async () => { throw new Error('bad ack') } })
  assert.equal((await runHandoff(h.args)).status, 'failed')
  assert.deepEqual(h.ran, ['prepare', 'start'])
  const p = projectHandoff(h.events)
  assert.deepEqual([p.status, p.error, p.pct], ['failed', 'bad ack', 40])
})

test('a drain failure after the switch concludes with a warning', async () => {
  const h = harness({ drain: async () => { throw new Error('loop still up') } })
  const res = await runHandoff(h.args)
  assert.deepEqual([res.status, res.warnings, projectHandoff(h.events).status], ['concluded', ['loop still up'], 'concluded'])
})

test('a manual successor pauses, then resumes from verify', async () => {
  const h = harness({ start: async () => ({ waiting: true, detail: 'open it' }) })
  assert.equal((await runHandoff(h.args)).status, 'waiting')
  assert.equal(projectHandoff(h.events).status, 'waiting')
  assert.deepEqual(h.ran, ['prepare'])
  assert.equal((await runHandoff({ ...h.args, resumeAt: 'verify' })).status, 'concluded')
  assert.deepEqual([projectHandoff(h.events).pct, projectHandoff(h.events).steps[1].status], [100, 'done'])
  await assert.rejects(runHandoff({ ...h.args, resumeAt: 'prepare' }), /cannot resume/)
  assert.equal(h.events.filter((e) => e.type === 'handoff_started').length, 1)
  assert.equal(projectHandoff([]), null)
})

test('a harness that bills past its plan needs a measured quota', () => {
  const grok = { harness: 'grok', enabled: true, available: true, start: 'auto', billsPastPlan: true, headroomPct: null, headroomCeilingPct: 80, priority: 1 }
  const manual = { harness: 'antigravity', enabled: true, available: true, start: 'manual', headroomPct: null, priority: 2 }
  const { ranked, excluded } = rankSuccessors([grok, manual], { from: 'claude' })
  assert.deepEqual(ranked.map((r) => r.harness), ['antigravity'])
  assert.deepEqual(excluded, [{ harness: 'grok', reason: 'quota_unmeasured' }])
  assert.equal(rankSuccessors([{ ...grok, headroomPct: 80 }], { from: 'claude' }).ranked[0].harness, 'grok')
})

const auto = { harness: 'grok', start: 'auto' }
const manual = { harness: 'antigravity', start: 'manual' }
const due = { measured: true, due: true, headroomPct: 5 }
const at = Date.UTC(2026, 11, 24)
const step = (x) => guardStep({ ranked: [auto, manual], now: at, ...x })

test('guard acts on one window about to run out even if the other is unread', () => {
  assert.deepEqual(step({ forecast: { measured: false, due: true, headroomPct: null } }).tryInOrder, ['grok', 'antigravity'])
  assert.deepEqual(step({ forecast: { measured: false, due: false } }), { state: 'unmeasured', withdraw: null, tryInOrder: null })
  assert.equal(step({ forecast: null }).state, 'unmeasured')
})

test('guard withdraws a waiting handoff once quota is back, and only then', () => {
  const waiting = { status: 'waiting' }
  assert.equal(step({ forecast: { measured: true, due: false, headroomPct: 30 }, handoff: waiting }).withdraw, 'quota_back')
  assert.equal(step({ forecast: { measured: true, due: false, headroomPct: 29 }, handoff: waiting }).withdraw, null)
  assert.equal(step({ forecast: { measured: true, due: false, headroomPct: 90 }, handoff: { status: 'concluded' } }).withdraw, null)
})

test('a waiting handoff gives way to an automatic successor, even inside the retry pause', () => {
  const waiting = { forecast: due, handoff: { status: 'waiting' }, retryAt: at + 1 }
  assert.deepEqual(step(waiting), { state: 'due', withdraw: 'automatic_successor', tryInOrder: ['grok', 'antigravity'] })
  assert.deepEqual(step({ ...waiting, ranked: [manual] }), { state: 'due', withdraw: null, tryInOrder: null })
  // One that just failed to start does not take the place of the one waiting.
  assert.equal(step({ ...waiting, failedAt: { grok: at - 60000 } }).withdraw, null)
})

test('guard passes over a successor that failed, retries after a pause, and says when nobody is left', () => {
  assert.deepEqual(step({ forecast: due, failedAt: { grok: at - 60000 } }).tryInOrder, ['antigravity'])
  assert.deepEqual(step({ forecast: due, failedAt: { grok: at - 61 * 60000 } }).tryInOrder, ['grok', 'antigravity'])
  assert.deepEqual(step({ forecast: due, ranked: [auto], failedAt: { grok: at - 60000 } }).tryInOrder, ['grok'], 'the only one is tried again')
  assert.equal(step({ forecast: due, retryAt: at + 1 }).tryInOrder, null)
  assert.deepEqual(step({ forecast: due, retryAt: at }).tryInOrder, ['grok', 'antigravity'])
  assert.deepEqual(step({ forecast: due, ranked: [] }).tryInOrder, [])
})

test('guard never starts a second handoff beside one still moving, but not forever', () => {
  const started = { type: 'handoff_started', id: 'H1', from: 'claude', to: 'antigravity', reason: 'quota', at: new Date(at - 120 * 60000).toISOString() }
  const verifying = (minAgo) => projectHandoff([started, { type: 'handoff_step', id: 'H1', phase: 'verify', status: 'running', at: new Date(at - minAgo * 60000).toISOString() }])
  assert.equal(step({ forecast: due, handoff: verifying(1) }).tryInOrder, null, 'accepted two hours after it started')
  assert.deepEqual(step({ forecast: due, handoff: verifying(16) }).tryInOrder, ['grok', 'antigravity'], 'stalled')
})
