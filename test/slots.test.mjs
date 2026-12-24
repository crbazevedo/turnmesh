import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateLoopPolicy } from '../src/loop-policy.mjs'
import { measureUtilization, planSlots, usableSlots } from '../src/slots.mjs'

const now = Date.parse('2026-12-24T12:00:00Z')
const at = (min) => new Date(now - min * 60000).toISOString()
const story = (id, file, kind = 'code', extra = {}) => ({ id, kind, project: 'turnmesh', contract: { doneCriteria: [{ id: 'C1', text: 'works' }], writeScope: [file], size: { files: 1, lines: 10 } }, ...extra })
const fleet = (over = {}) => ({
  claude: { start: 'auto', capacity: 2, headroomPct: 25 },
  antigravity: { start: 'auto', capacity: 2 },
  grok: { start: 'auto', capacity: 2, billsPastPlan: true, available: false, until: '2026-12-27T18:35:26.000Z' },
  gemini: { start: 'none', capacity: 1 },
  codex: { enabled: false, capacity: 1 },
  ...over
})
const reasonOf = (idle, id) => idle.find((i) => i.harness === id)?.reason

test('every free slot gets a task, spread across the harnesses that can work', () => {
  const ready = ['a', 'b', 'c', 'd', 'e'].map((id) => story(id, `src/${id}.mjs`))
  const { assignments, idle, held } = planSlots({ ready, harnesses: fleet(), now })
  const count = (h) => assignments.filter((a) => a.harness === h).length
  assert.deepEqual([count('claude'), count('antigravity'), assignments.length], [2, 2, 4])
  assert.equal(held[0].taskId, 'e')
  assert.deepEqual([reasonOf(idle, 'grok'), reasonOf(idle, 'gemini'), reasonOf(idle, 'codex')], ['unavailable', 'no_way_to_start', 'disabled'])
})

test('running tasks use up slots, and shared files never run together', () => {
  const active = [{ ...story('x', 'src/x.mjs'), harness: 'claude' }]
  const ready = [story('same', 'src/x.mjs'), story('y', 'src/y.mjs'), story('y2', 'src/y.mjs')]
  const res = planSlots({ ready, active, harnesses: fleet(), now })
  assert.deepEqual(res.assignments.map((a) => a.taskId), ['y'])
  assert.deepEqual(res.held.map((h) => [h.taskId, h.action]), [['same', 'wait'], ['y2', 'wait']])
  assert.equal(planSlots({ ready, active, harnesses: fleet(), maxActive: 1, now }).assignments.length, 0)
})

test('work without a contract only runs alone, and a project may be named in the contract', () => {
  const bare = [{ id: 'u1', kind: 'code' }, { id: 'u2', kind: 'code' }]
  const alone = planSlots({ ready: bare, harnesses: fleet(), requireContracts: false, now })
  assert.deepEqual([alone.assignments.map((a) => a.taskId), alone.held[0].action], [['u1'], 'clarify'])
  const inProject = (id, project) => { const { project: _, ...t } = story(id, 'README.md'); return { ...t, contract: { ...t.contract, project } } }
  assert.equal(planSlots({ ready: [inProject('p', 'one'), inProject('q', 'two')], harnesses: fleet(), now }).assignments.length, 2)
})

test('a harness that could charge or is nearly out of quota offers no slot', () => {
  const grok = { start: 'auto', capacity: 2, billsPastPlan: true }
  assert.equal(usableSlots(grok, now).reason, 'could_bill')
  assert.equal(usableSlots({ ...grok, headroomPct: 0 }, now).reason, 'quota_low')
  assert.equal(usableSlots({ ...grok, headroomPct: 60 }, now).slots, 2)
  // The recorded outage ends by itself once its time has passed.
  assert.equal(usableSlots({ capacity: 3, available: false, until: at(1) }, now).slots, 3)
  assert.equal(usableSlots({ capacity: 3, available: false }, now).reason, 'unavailable')
})

test('a review goes to someone other than the author', () => {
  for (const authorHarness of ['claude', 'antigravity']) {
    const [a] = planSlots({ ready: [story('r', 'src/r.mjs', 'review', { authorHarness })], harnesses: fleet(), now }).assignments
    assert.notEqual(a.harness, authorHarness)
    assert.equal(a.independentReview, true)
  }
})

test('the policy fills all slots, then looks ahead, and says why the rest is idle', () => {
  const discovery = { loop: 'bug_hunt', project: 'turnmesh', due: false }
  const base = { now, harnesses: fleet(), maxActive: 5, requireContracts: true, lastRetroAt: at(1), discovery }
  const filled = evaluateLoopPolicy({ ...base, readyTasks: [story('a', 'a'), story('b', 'b')] })
  assert.equal(filled.action, 'fill_slots')
  assert.equal(new Set(filled.assignments.map((a) => a.harness)).size, 2)

  const running = [{ ...story('a', 'a'), harness: 'antigravity', startedAt: at(1) }]
  const looking = evaluateLoopPolicy({ ...base, activeTasks: running })
  assert.deepEqual([looking.action, looking.reason], ['run_discovery', 'idle_slots'])
  assert.ok(looking.harness)
  const routine = { id: 'replay-past-failure', maxMinutes: 30 }
  assert.deepEqual(evaluateLoopPolicy({ ...base, activeTasks: running, discovery: { ...discovery, routine } }).routine, routine)

  const busy = evaluateLoopPolicy({ ...base, activeTasks: [...running, { id: 'd', kind: 'discovery', harness: 'claude', startedAt: at(1) }] })
  assert.equal(busy.action, 'monitor_active')
  assert.equal(reasonOf(busy.idle, 'claude'), 'no_work_for_it')

  const nobody = evaluateLoopPolicy({ ...base, harnesses: { grok: fleet().grok }, readyTasks: [story('a', 'a')] })
  assert.equal(nobody.action, 'wait_capacity')
  assert.equal(reasonOf(nobody.idle, 'grok'), 'unavailable')
  // A free harness that cannot do this work is no reason to blame the contract.
  const wrongKind = evaluateLoopPolicy({ ...base, discovery: null, harnesses: { gemini: { start: 'auto', capacity: 1 } }, readyTasks: [story('a', 'a')] })
  assert.equal(wrongKind.action, 'wait_capacity')
  const mixed = evaluateLoopPolicy({ ...base, discovery: null, harnesses: { gemini: { start: 'auto', capacity: 1 } }, readyTasks: [story('a', 'a'), { id: 'bare', kind: 'code' }] })
  assert.deepEqual([mixed.action, mixed.taskId], ['prepare_task', 'bare'])
})

test('utilization is busy slot time over open slot time', () => {
  const events = [
    { type: 'task_dispatched', taskId: 'a', harness: 'claude', at: at(100) },
    { type: 'task_dispatched', taskId: 'b', harness: 'claude', at: at(100) },
    { type: 'task_completed', taskId: 'a', at: at(50) },
    { type: 'task_status', taskId: 'b', status: 'aguardando_externo', at: at(50) },
    { type: 'harness_unavailable', harness: 'antigravity', until: at(50), at: at(100) },
    { type: 'task_dispatched', taskId: 'c', harness: 'antigravity', at: at(25) }
  ]
  const u = measureUtilization({ events, capacity: { claude: 2, antigravity: 1, grok: 1 }, availability: { grok: { available: false, at: at(200), until: null } }, now })
  assert.equal(u.harnesses.claude.pct, 50)
  assert.equal(u.harnesses.antigravity.pct, 50) // open only for the last 50 minutes
  assert.equal(u.harnesses.grok.pct, null)
  assert.equal(u.pct, Math.round((125 / 250) * 100))
  assert.equal(measureUtilization({ events, now }).harnesses.claude.pct, null)
  const early = measureUtilization({ events, capacity: { claude: 1 }, now: now - 200 * 60000 })
  assert.deepEqual([early.from, early.pct], [early.to, null])
  assert.equal(measureUtilization({ events: [], capacity: { claude: 1 }, now }).pct, null)
})
