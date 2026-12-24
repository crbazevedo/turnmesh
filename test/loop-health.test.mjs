import test from 'node:test'
import assert from 'node:assert/strict'
import { errandRotation, loopHealth } from '../src/loop-health.mjs'

const now = Date.parse('2026-12-24T12:00:00Z')
const ago = (min) => new Date(now - min * 60000).toISOString()
const found = (loop, min, more = {}) => ({ type: 'discovery_run', loop, at: ago(min), project: 'app', filed: ['A-1'], ...more })
const health = (o) => Object.fromEntries(loopHealth({ mode: 'max_throughput', now, ...o }).map((l) => [l.id, l]))

test('lateness comes from the time a loop should have run', () => {
  const state = (min) => health({ events: [found('bug_hunt', min)] }).bug_hunt
  assert.deepEqual([state(59).state, state(61).state, state(121).state], ['on_time', 'late', 'overdue'])
  assert.equal(state(61).lateMs, 60000)
  assert.equal(state(59).dueAt, ago(-1))
})

test('a loop without a record is not healthy, and one that is off is not late', () => {
  const h = health({})
  assert.deepEqual([h.reporting.state, h.bug_hunt.state], ['no_record', 'no_record'])
  const frozen = health({ mode: 'release_freeze', events: [found('self_improve', 9999)] }).self_improve
  assert.deepEqual([frozen.state, frozen.intervalSec, frozen.dueAt], ['off', null, null])
})

test('a loop that waits by rule says why', () => {
  const events = [found('proactive_horizon', 60), found('bug_hunt', 300), { type: 'task_dispatched', at: ago(30), taskId: 'T1' }]
  const full = health({ events, ready: 3, active: 1, outerShare: 0.1 })
  assert.deepEqual([full.proactive_horizon.state, full.bug_hunt.state, full.job_shop.state], ['holding', 'overdue', 'on_time'])
  assert.match(full.proactive_horizon.reason, /enough work/)
  assert.match(health({ events, ready: 1, outerShare: 0.3 }).bug_hunt.reason, /share of the time/)
  assert.equal(health({ events }).job_shop.state, 'holding', 'nothing to start')
  assert.equal(health({ events, ready: 1, active: 0 }).job_shop.state, 'overdue', 'ready work and nobody on it')
})

test('runs carry what was done and found; rituals count as planning', () => {
  const h = health({ events: [found('bug_hunt', 90, { routine: 'find-and-report-bugs' }), found('bug_hunt', 10, { filed: [] }), found('bug_hunt', 2000), found('bug_hunt', -5)], rituals: [{ at: ago(20), type: 'retro' }] })
  assert.deepEqual(h.bug_hunt.runs.map((r) => [r.what, r.filed, r.found]), [['find-and-report-bugs', 1, true], [null, 0, false]])
  assert.deepEqual([h.planning_rituals.state, h.planning_rituals.runs[0].what], ['on_time', 'retro'])
})

test('rotation counts errands by project, and says how many runs named none', () => {
  const routines = [{ id: 'a', title: 'A', loop: 'bug_hunt', weight: 1 }, { id: 'b', title: 'B', loop: 'bug_hunt', weight: 3 }]
  const events = [found('bug_hunt', 30, { routine: 'a' }), found('bug_hunt', 20, { routine: 'a', project: 'web', filed: ['A-2', 'A-3'] }), found('bug_hunt', 10), found('bug_hunt', 20000, { routine: 'b' })]
  const r = errandRotation({ events, routines, projects: ['app', 'web'], now })
  assert.deepEqual([r.runs, r.unnamed, r.covered, r.total], [3, 1, 1, 2])
  assert.deepEqual([r.errands[0].byProject, r.errands[0].filed, r.errands[0].lastProject], [{ app: 1, web: 1 }, 3, 'web'])
  assert.deepEqual([r.errands[1].runs, r.errands[1].lastAt], [0, null])
  assert.deepEqual(r.next.find((n) => n.loop === 'bug_hunt'), { loop: 'bug_hunt', project: 'web', routine: 'b' })
})
