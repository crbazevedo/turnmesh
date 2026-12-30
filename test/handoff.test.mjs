import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertLease, forecastOutage, forecastWindow, guardReturn, guardStep,HANDOFF_PHASES, projectHandoff, rankSuccessors, runHandoff, verifyAck } from '../src/handoff.mjs'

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

// ---- TM-187 self-driving handoff, all side effects faked ----
import { assessCycle, assessSession, autoHandoffSteps, buildBrief, panelRecorder, parseAck, RECORD_DEFAULTS } from '../src/handoff.mjs'

const st = { lastSeq: 7, nextAction: 'dispatch_ready', openTasks: ['T1', 'T2'] }
function autoRig({ replies, cycleAfter = 0, openFail = false } = {}) {
  const log = []
  let t = 0
  const lease = { current: 'claude' }
  const adopted = []
  const deps = {
    legacyUnverified: true, stageToken: async () => true,
    now: () => t, sleep: async (ms) => { t += ms },
    readState: async () => st,
    openSession: async (a) => { if (openFail) throw new Error('no harness'); log.push(['open', a.harness]); return { sessionId: 'S9', resume: 'open S9' } },
    sendMessage: async (id, text) => { log.push(['send', text]) },
    readReply: async () => replies(t, lease.current, log),
    readLease: async () => ({ ...lease }),
    adoptToken: async (token) => { adopted.push(token) },
    // Compare-and-swap: refuses unless the lease is still what the caller read.
    moveLease: async (next, expected) => {
      if (lease.current !== expected.current || lease.token !== expected.token) throw new Error('lease changed')
      Object.assign(lease, next)
      log.push(['lease', next.current])
    },
    stopOld: async () => { log.push(['stop']); return { ticks: 2, watchers: 1 } }
  }
  const events = []
  const run = (opts = {}) => runHandoff({ id: 'H1', from: 'claude', to: 'antigravity', reason: 'quota', emit: (e) => events.push({ at: String(events.length), ...e }), steps: autoHandoffSteps({ id: 'H1', from: 'claude', to: 'antigravity', deps, ...opts }) })
  return { log, events, lease, adopted, deps, run }
}
const good = (t, holder) => ({ at: t, ack: { handoffId: 'H1', ...st }, tick: { registered: true, own: true, firedAt: t }, cycle: holder === 'antigravity' ? { at: t, ok: true } : null })

test('brief carries the state and no home paths', () => {
  const b = buildBrief({ id: 'H1', from: 'claude', to: 'antigravity', expected: st })
  assert.match(b, /STANDBY/)
  assert.match(b, /"lastSeq":7/)
  assert.doesNotMatch(b, /\/Users\//)
  assert.deepEqual(parseAck('here: {"a":1} ok'), { a: 1 })
  assert.equal(parseAck('nope'), null)
})

test('happy path: opens, checks, moves after a cycle, then stops the old one', async () => {
  const r = autoRig({ replies: good })
  const res = await r.run()
  assert.equal(res.status, 'concluded')
  assert.deepEqual(r.log.map((x) => x[0]), ['open', 'lease', 'stop'])
  const p = projectHandoff(r.events)
  assert.deepEqual([p.status, p.pct, p.sessionId], ['concluded', 100, 'S9'])
  assert.match(p.steps[4].detail, /Open session S9/)
})

test('drift gets a message naming what is missing, then passes', async () => {
  let n = 0
  const r = autoRig({ replies: (t, h) => (n++ < 1 ? { at: t + 1, ack: { handoffId: 'H1', lastSeq: 3, nextAction: 'x', openTasks: [] }, tick: null } : good(t + 1, h)) })
  assert.equal((await r.run()).status, 'concluded')
  const sent = r.log.filter((x) => x[0] === 'send')
  assert.equal(sent.length, 1)
  assert.match(sent[0][1], /lastSeq.*tick: create your own/s)
})

test('a tick that has not fired waits quietly, then nudges after the stall limit', async () => {
  const quiet = { stallMs: 1000, pollMs: 400 }
  const a = (now) => assessSession({ reply: { at: 0, ack: { handoffId: 'H1', ...st }, tick: { registered: true, own: false } }, expected: { handoffId: 'H1', ...st }, since: 0, now, startedAt: 0, ...quiet })
  assert.equal(a(500).status, 'wait')
  assert.match(a(1000).message, /not fired/)
  assert.equal(assessSession({ reply: null, expected: { handoffId: 'H1', ...st }, since: 0, now: 1000, ...quiet }).status, 'nudge')
})

test('a session that never recovers is dropped after the limit and the old one stays in charge', async () => {
  const r = autoRig({ replies: () => null })
  const res = await r.run({ maxNudges: 2, stallMs: 1000, pollMs: 500 })
  assert.deepEqual([res.status, res.phase], ['failed', 'verify'])
  assert.equal(r.log.filter((x) => x[0] === 'send').length, 2)
  assert.deepEqual(r.log.filter((x) => x[0] === 'lease' || x[0] === 'stop'), [])
  assert.equal(r.lease.current, 'claude')
  assert.match(projectHandoff(r.events).error, /claude stays in charge/)
})

test('no cycle after the role moves puts the role back and stops nothing', async () => {
  const r = autoRig({ replies: (t, h) => ({ ...good(t, 'claude') }) })
  const res = await r.run({ trialMs: 2000, pollMs: 500 })
  assert.deepEqual([res.status, res.phase, r.lease.current], ['failed', 'switch', 'claude'])
  assert.deepEqual(r.log.filter((x) => x[0] !== 'open').map((x) => x.join(':')), ['lease:antigravity', 'lease:claude'])
  assert.equal(assessCycle({ reply: { cycle: { at: 5, ok: false } }, movedAt: 1, now: 6 }).status, 'failed')
  assert.equal(assessCycle({ reply: { cycle: { at: 0, ok: true } }, movedAt: 1, now: 2 }).status, 'wait')
})

test('a session that cannot open fails before anything moves', async () => {
  const r = autoRig({ replies: good, openFail: true })
  const res = await r.run()
  assert.deepEqual([res.status, res.phase, r.log.length], ['failed', 'start', 0])
})

// ---- review of TM-187 ----
const fast = { trialMs: 2000, pollMs: 500, readMs: 20 }
const idle = (t) => good(t, 'claude') // passes the checklist, never completes a cycle
/** Replaces readReply once the successor holds the role. */
const onTrial = (r, fn) => {
  const read = r.deps.readReply
  r.deps.readReply = async (id) => (r.lease.current === 'antigravity' ? fn(() => read(id)) : read(id))
}
const failsBack = async (r) => assert.deepEqual([(await r.run(fast)).status, r.lease.current], ['failed', 'claude'])

test('F1: a read that keeps throwing in the trial returns the role', async () => {
  const r = autoRig({ replies: good })
  onTrial(r, async () => { throw new Error('read failed') })
  await failsBack(r)
})

test('F1: one transient read error in the trial is tolerated', async () => {
  const r = autoRig({ replies: good })
  let n = 0
  onTrial(r, async (read) => { if (n++ === 0) throw new Error('blip'); return read() })
  assert.equal((await r.run(fast)).status, 'concluded')
})

test('F1: a sleep that rejects in the trial returns the role', async () => {
  const r = autoRig({ replies: idle })
  r.deps.sleep = async () => { throw new Error('interrupted') }
  await failsBack(r)
})

test('F1: a move that commits and then throws is undone', async () => {
  const r = autoRig({ replies: good })
  const move = r.deps.moveLease
  r.deps.moveLease = async (next, expected) => {
    await move(next, expected)
    if (r.lease.current === 'antigravity') throw new Error('timeout after write')
  }
  await failsBack(r)
})

test('F1: a read that never settles does not outlive the trial', { timeout: 3000 }, async () => {
  const r = autoRig({ replies: good })
  onTrial(r, () => { r.deps.sleep(500); return new Promise(() => {}) })
  await failsBack(r)
})

test('F2: rollback fences off the successor and hands the old coordinator the new token', async () => {
  const r = autoRig({ replies: idle })
  await failsBack(r)
  assert.throws(() => assertLease(r.lease, 'H1'), /lease held by claude/)
  assert.doesNotThrow(() => assertLease(r.lease, r.adopted.at(-1)))
})

test('F3: a long verify keeps reporting, so the guard sees it running', async () => {
  const r = autoRig({ replies: () => null })
  const events = []
  const emit = (e) => events.push({ at: new Date(at + r.deps.now()).toISOString(), ...e })
  await runHandoff({ id: 'H1', from: 'claude', to: 'antigravity', reason: 'quota', emit, steps: autoHandoffSteps({ id: 'H1', from: 'claude', to: 'antigravity', deps: r.deps }) })
  const times = events.map((e) => Date.parse(e.at))
  assert.ok(times.at(-1) - times[0] > 15 * MIN)
  assert.ok(Math.max(...times.slice(1).map((t, i) => t - times[i])) < 15 * MIN)
})

test('F3: a late failing handoff does not take the role from another successor', async () => {
  const r = autoRig({ replies: idle })
  onTrial(r, async () => { Object.assign(r.lease, { current: 'grok', token: 'H2' }); return null })
  assert.equal((await r.run(fast)).status, 'failed')
  assert.deepEqual(r.lease, { current: 'grok', token: 'H2' })
})

test('F3: the role is not moved when the old coordinator no longer holds it', async () => {
  const r = autoRig({ replies: good })
  Object.assign(r.lease, { current: 'grok', token: 'H0' })
  assert.deepEqual([(await r.run(fast)).status, r.lease.current], ['failed', 'grok'])
})

test('F3: a role taken away during the trial stops nothing', async () => {
  const r = autoRig({ replies: good })
  onTrial(r, async (read) => {
    const reply = await read()
    Object.assign(r.lease, { current: 'grok', token: 'H2' })
    return reply
  })
  assert.equal((await r.run(fast)).status, 'failed')
  assert.ok(!r.log.some((x) => x[0] === 'stop'))
})

test('F4: a cycle without a success result is not a completed cycle', () => {
  for (const ok of [null, undefined]) {
    assert.equal(assessCycle({ reply: { cycle: { at: 101, ok } }, movedAt: 100, now: 102 }).status, 'wait')
    assert.equal(assessCycle({ reply: { cycle: { at: 101, ok } }, movedAt: 100, now: 100 + 15 * MIN }).status, 'failed')
  }
})

test('F5: a failing stop is retried, and the user is still told what to open', async () => {
  const r = autoRig({ replies: good })
  let calls = 0
  r.deps.stopOld = async () => { calls += 1; throw new Error('loop still up') }
  const res = await r.run(fast)
  assert.equal(res.status, 'concluded')
  assert.ok(calls > 1)
  for (const text of [res.warnings[0], projectHandoff(r.events).steps[4].detail]) assert.match(text, /Open session S9.*NOT stopped.*loop still up/)
})

test('F6: a cycle from before the role moved does not pass the trial', async () => {
  const r = autoRig({ replies: good })
  const move = r.deps.moveLease
  r.deps.moveLease = async (next, expected) => { await r.deps.sleep(500); await move(next, expected) }
  onTrial(r, async () => ({ cycle: { at: 300, ok: true } }))
  await failsBack(r)
})

test('F7: the first JSON object is read, whatever follows it', () => {
  assert.deepEqual(parseAck('{"a":"}{\\"","b":{"c":1}}\nTick created: {"every":"5m"}'), { a: '}{"', b: { c: 1 } })
  assert.deepEqual(parseAck('use {braces} or a lone { then {"a":1}'), { a: 1 })
})

// ---- the successor runs out of quota just after taking over ----
const roleLease = { current: 'antigravity', token: 'H1' }
const spentNow = { until: at + 60 * MIN }
const back = (x) => guardReturn({ lease: roleLease, outage: spentNow, previous: { harness: 'claude', headroomPct: 80 }, now: at, ...x })

test('guard returns the role when the coordinator is out and the previous holder is healthy', () => {
  assert.deepEqual(back(), { return: true, to: 'claude', reason: 'coordinator_out' })
  assert.equal(back({ outage: { until: null } }).return, true, 'no known reset time')
})

test('guard keeps the role where it is when the previous holder cannot take it', () => {
  const why = (previous) => back({ previous })
  assert.deepEqual(why({ harness: 'claude', headroomPct: 80, outage: spentNow }), { return: false, to: null, reason: 'previous_out' })
  assert.equal(why({ harness: 'claude', headroomPct: 3 }).reason, 'previous_out')
  assert.equal(why({ harness: 'claude', headroomPct: null }).reason, 'previous_unmeasured')
  assert.equal(why(null).reason, 'no_previous_holder')
  assert.equal(why({ harness: 'antigravity', headroomPct: 80 }).reason, 'no_previous_holder')
})

test('guard does nothing without a current outage', () => {
  for (const outage of [null, { until: at - MIN }]) assert.deepEqual(back({ outage }), { return: false, to: null, reason: 'no_outage' })
})

test('the knowledge base recognises a role that was never returned', () => {
  const { modes } = JSON.parse(readFileSync(new URL('../kb/failure-modes.json', import.meta.url), 'utf8'))
  const mode = modes.find((m) => m.id === 'FM-COORDINATOR-QUOTA')
  assert.match('coordinator ran out of quota and nobody returned the role', new RegExp(mode.pattern, 'i'))
})

// ---- TM-189: a recording of each real handoff, with a fake recorder or browser ----
function camera(h) {
  const seen = []
  const record = async () => {
    seen.push(['start', h.events.length])
    return { stop: async () => { seen.push(['stop', h.events.at(-1).type]); return 'clip.webm' } }
  }
  return { seen, record }
}

test('TM-189 C1: recording starts before the first event and stops after the last', async () => {
  const h = harness()
  const c = camera(h)
  const res = await runHandoff({ ...h.args, record: c.record })
  assert.deepEqual(c.seen, [['start', 0], ['stop', 'handoff_concluded']])
  assert.deepEqual(res.video, { path: 'clip.webm', reason: null })
  assert.deepEqual(projectHandoff(h.events).videos, [res.video])
})

test('TM-189 C1: a wait for the user ends one clip and resuming starts another; rehearsals are not filmed', async () => {
  const h = harness({ start: async () => ({ waiting: true }) })
  const c = camera(h)
  await runHandoff({ ...h.args, record: c.record })
  await runHandoff({ ...h.args, record: c.record, resumeAt: 'verify' })
  assert.deepEqual(c.seen.map((x) => x[0]), ['start', 'stop', 'start', 'stop'])
  assert.equal(projectHandoff(h.events).videos.length, 2)
  const r = harness()
  const unused = camera(r)
  assert.equal((await runHandoff({ ...r.args, rehearsal: true, record: unused.record })).video, undefined)
  assert.deepEqual(unused.seen, [])
})

test('TM-189 C2: a failed handoff and a returned role are on film before it stops', async () => {
  const h = harness({ verify: async () => { throw new Error('bad ack') } })
  const c = camera(h)
  assert.equal((await runHandoff({ ...h.args, record: c.record })).status, 'failed')
  assert.deepEqual(c.seen.at(-1), ['stop', 'handoff_failed'])

  const r = autoRig({ replies: idle })
  let atStop
  const record = async () => ({ stop: async () => { atStop = [r.events.at(-1).type, r.lease.current]; return 'back.webm' } })
  const steps = autoHandoffSteps({ id: 'H1', from: 'claude', to: 'antigravity', deps: r.deps, ...fast })
  await runHandoff({ id: 'H1', from: 'claude', to: 'antigravity', reason: 'quota', steps, record, emit: (e) => r.events.push(e) })
  assert.deepEqual(atStop, ['handoff_failed', 'claude'])
})

test('TM-189 C2: the recording is closed even when the event log breaks', async () => {
  const h = harness()
  let stopped = 0
  const emit = (e) => { if (e.type === 'handoff_step') throw new Error('log unavailable') }
  await assert.rejects(runHandoff({ ...h.args, emit, record: async () => ({ stop: async () => { stopped += 1 } }) }), /log unavailable/)
  assert.equal(stopped, 1)
})

test('TM-189 C3: without a browser the handoff goes on and says there is no video', async () => {
  const h = harness()
  const load = async () => { throw new Error("Cannot find package 'playwright'\n    at somewhere") }
  const res = await runHandoff({ ...h.args, record: panelRecorder({ url: 'http://127.0.0.1:1/', dir: 'v', load }) })
  assert.deepEqual([res.status, res.video], ['concluded', { path: null, reason: "Cannot find package 'playwright'" }])
  assert.deepEqual(projectHandoff(h.events).videos, [res.video])
})

test('TM-189 C3: a recorder that hangs or fails to save does not hold the handoff', { timeout: 3000 }, async () => {
  let late = 0
  const slow = () => new Promise((resolve) => setTimeout(() => resolve({ stop: async () => { late += 1 } }), 60))
  const res = await runHandoff({ ...harness().args, record: slow, recordTimeoutMs: 20 })
  assert.match(res.video.reason, /did not answer/)
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.equal(late, 1, 'one that starts too late is closed')
  for (const stop of [async () => { throw new Error('disk full') }, () => new Promise(() => {}), async () => null]) {
    const out = await runHandoff({ ...harness().args, record: async () => ({ stop }), recordTimeoutMs: 20 })
    assert.deepEqual([out.status, out.video.path, Boolean(out.video.reason)], ['concluded', null, true])
  }
})

/** Stands in for Playwright, noting what is called on it. */
function fakeBrowser({ ok = true, ...faults } = {}) {
  const calls = []
  const page = {
    goto: async (url) => { calls.push(['goto', url]); return { ok: () => ok, status: () => 403 } },
    video: () => ({ path: async () => 'v/clip.webm' }),
    waitForTimeout: async (ms) => { calls.push(['hold', ms]) }
  }
  const context = { newPage: async () => page, close: async () => { calls.push(['saved']) } }
  const browser = { newContext: async (o) => { calls.push(['record', o.recordVideo.dir]); return context }, close: async () => { calls.push(['closed']) } }
  Object.assign(page, faults.page)
  Object.assign(context, faults.context)
  return { calls, load: async () => ({ chromium: { launch: async () => browser } }) }
}

test('TM-189: panelRecorder films the panel page and saves the file on stop', async () => {
  const b = fakeBrowser()
  const rec = await panelRecorder({ url: 'http://panel/', dir: 'v', holdMs: 5, load: b.load })()
  assert.equal(await rec.stop(), 'v/clip.webm')
  assert.deepEqual(b.calls, [['record', 'v'], ['goto', 'http://panel/'], ['hold', 5], ['saved'], ['closed']])
  const refused = fakeBrowser({ ok: false })
  await assert.rejects(panelRecorder({ url: 'http://panel/', dir: 'v', load: refused.load })(), /answered 403/)
  assert.deepEqual(refused.calls.at(-1), ['closed'])
})

const hang = () => new Promise(() => {})

test('TM-189: a hung browser is still closed', { timeout: 3000 }, async () => {
  for (const faults of [{ context: { close: hang } }, { page: { waitForTimeout: hang } }]) {
    const b = fakeBrowser(faults)
    const rec = await panelRecorder({ url: 'http://panel/', dir: 'v', holdMs: 5, deadlineMs: 20, load: b.load })()
    await assert.rejects(rec.stop(), /did not answer/)
    assert.deepEqual(b.calls.at(-1), ['closed'])
  }
  for (const faults of [{ context: { newPage: hang } }, { page: { goto: hang } }]) {
    const b = fakeBrowser(faults)
    await assert.rejects(panelRecorder({ url: 'http://panel/', dir: 'v', deadlineMs: 20, load: b.load })(), /did not answer/)
    assert.deepEqual(b.calls.at(-1), ['closed'])
  }
  assert.ok(RECORD_DEFAULTS.holdMs < RECORD_DEFAULTS.deadlineMs && RECORD_DEFAULTS.deadlineMs < RECORD_DEFAULTS.timeoutMs)
})

test('TM-189: a panel URL with a token reaches no event or result', async () => {
  const url = 'http://user:s3cret-pass@panel/?token=s3cret-token'
  for (const [message, reason] of [
    [`page.goto: net::ERR_CONNECTION_REFUSED at ${url}\nCall log:\n  - navigating to "${url}"`, 'the panel could not be opened (net::ERR_CONNECTION_REFUSED)'],
    [`page.goto: Protocol error: Cannot navigate to invalid URL ${url}`, 'the panel could not be opened']
  ]) {
    const h = harness()
    const b = fakeBrowser({ page: { goto: async () => { throw new Error(message) } } })
    const res = await runHandoff({ ...h.args, record: panelRecorder({ url, dir: 'v', load: b.load }) })
    assert.deepEqual(res.video, { path: null, reason })
    assert.doesNotMatch(JSON.stringify([res, h.events, projectHandoff(h.events)]), /s3cret/)
    assert.deepEqual(b.calls.at(-1), ['closed'])
  }
})

test('F8: the rollback keeps trying until the old coordinator really has the role', async () => {
  const r = autoRig({ replies: idle })
  const { moveLease, adoptToken } = r.deps
  let moves = 0
  let adopts = 0
  r.deps.moveLease = async (next, held) => {
    if (next.current === 'claude' && (moves += 1) <= 6) throw new Error('store unavailable')
    return moveLease(next, held)
  }
  r.deps.adoptToken = async (token) => { if ((adopts += 1) <= 5) throw new Error('busy'); return adoptToken(token) }
  assert.equal((await r.run({ ...fast, trialMs: 60 * 60000 })).status, 'failed')
  assert.doesNotThrow(() => assertLease(r.lease, r.adopted.at(-1)))
  assert.equal(moves, 7, 'a token already written is not replaced while it waits to be adopted')
})
test('F8: an old session that is slow to pick the role up ends the handoff as failed, and can still pick it up later', async () => {
  const r = autoRig({ replies: idle }); let saved
  r.deps.adoptToken = async (token) => { saved = token; throw new Error('session closed') }
  assert.match(JSON.stringify(await r.run(fast)), /failed.*has not picked it up yet/)
  assert.deepEqual({ ...r.lease }, { current: 'claude', token: saved }) // the token it was given is the one that works
})
test('F8: a progress report that throws does not stop the rollback', async () => {
  const r = autoRig({ replies: idle })
  const { adoptToken } = r.deps; let adopts = 0
  r.deps.adoptToken = async (token) => { r.breakReports = (adopts += 1) <= 5; if (r.breakReports) throw new Error('busy'); return adoptToken(token) }
  const steps = autoHandoffSteps({ id: 'H1', from: 'claude', to: 'antigravity', deps: r.deps, ...fast, trialMs: 60 * 60000 })
  const res = await runHandoff({ id: 'H1', from: 'claude', to: 'antigravity', reason: 'quota', steps, emit: () => { if (r.breakReports) throw new Error('log unavailable') } })
  assert.deepEqual([res.status, r.lease.current, adopts], ['failed', 'claude', 6])
})

// ---- TM-221 takeover checklist ----
import { runTakeover, takeoverChecklist } from '../src/loop-health.mjs'

const clock = Date.parse('2026-12-24T12:00:00Z')
const ago = (min) => new Date(clock - min * 60000).toISOString()
function takeoverRig({ loops = {}, over = {}, rig = {}, run = {} } = {}) {
  const r = autoRig({ replies: good, ...rig })
  const started = (what) => async (target) => { r.log.push([what, target.harness, target.sessionId]) }
  const deps = { startSchedule: started('schedule'), startWatcher: started('watcher'), readLoops: async () => ({ now: clock, aliveAt: ago(0), events: [], ...loops }), ...over }
  const go = () => runTakeover({ id: 'H1', from: 'claude', to: 'antigravity', reason: 'quota', emit: (e) => r.events.push({ at: String(r.events.length), ...e }), steps: autoHandoffSteps({ id: 'H1', from: 'claude', to: 'antigravity', deps: r.deps }), deps, timeoutMs: 20, ...run })
  return { ...r, go }
}
const oldRun = { events: [{ type: 'discovery_run', loop: 'proactive_horizon', at: ago(3 * 24 * 60) }], eligibleSince: { proactive_horizon: clock - 3 * 24 * 3600000 } }

test('TM-221 C1: takeover starts the new schedule and watcher after the old ones stop', async () => {
  const r = takeoverRig()
  const res = await r.go()
  assert.deepEqual(r.log.map((x) => x[0]), ['open', 'lease', 'stop', 'schedule', 'watcher'])
  assert.deepEqual(r.log.slice(-2).map((x) => x.slice(1)), [['antigravity', 'S9'], ['antigravity', 'S9']])
  assert.deepEqual([res.status, res.loops.schedule, res.loops.watcher, res.loops.checked, res.warnings], ['concluded', true, true, true, []])
  assert.equal(projectHandoff(r.events).status, 'concluded')
})

test('TM-221 C2: an overdue loop is in the handoff result and the log', async () => {
  const r = takeoverRig({ loops: oldRun })
  const res = await r.go()
  assert.deepEqual(res.loops.problems.map((p) => [p.id, p.state]), [['proactive_horizon', 'overdue']])
  assert.match(res.warnings.join(), /proactive_horizon is overdue/)
  assert.deepEqual(r.events.at(-1).problems, res.loops.problems)
  assert.equal(r.events.at(-1).type, 'handoff_loops')
})

test('TM-221 C2: with no recent sign of life the loop is offline, and a silent log is not healthy', async () => {
  for (const aliveAt of [ago(60), undefined]) {
    const loops = { ...oldRun, ...(aliveAt ? { aliveAt } : {}) }
    const r = takeoverRig({ loops, over: aliveAt ? {} : { readLoops: async () => ({ now: clock, ...oldRun }) } })
    const res = await r.go()
    assert.deepEqual(res.loops.problems.map((p) => [p.id, p.state]), [['proactive_horizon', 'offline']])
    assert.ok(res.loops.unrecorded.includes('job_shop'))
  }
})

test('TM-221: a start or check that fails is reported, and the rest still runs', async () => {
  const r = takeoverRig({ over: { startSchedule: () => new Promise(() => {}), readLoops: async () => { throw new Error('log unreadable') } } })
  const res = await r.go()
  assert.deepEqual([res.status, res.loops.schedule, res.loops.watcher, res.loops.checked], ['concluded', false, true, false])
  assert.match(res.warnings.join('; '), /schedule failed: did not answer.*loops failed: log unreadable/)
})

test('TM-221: nothing is started when the role did not move', async () => {
  for (const opts of [{ rig: { openFail: true } }, { run: { rehearsal: true } }]) {
    const r = takeoverRig(opts)
    const res = await r.go()
    assert.equal(res.loops, undefined)
    assert.deepEqual(r.log.filter((x) => x[0] === 'schedule' || x[0] === 'watcher'), [])
  }
})

test('a takeover with aliveAt left undefined still reports loops as never seen running', async () => {
  const read = (more) => takeoverChecklist({ harness: 'claude', deps: { startSchedule: async () => {}, startWatcher: async () => {}, readLoops: async () => ({ now: clock, ...oldRun, ...more }) } })
  const result = await read({ aliveAt: undefined })
  assert.ok(result.problems.some((p) => p.state === 'offline'), JSON.stringify(result.problems))
  assert.deepEqual(result.problems, (await read({ aliveAt: null })).problems)
})
