import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DISCOVERY_LOOPS, OUTER_SHARE, nextDiscovery, recordDiscovery, validateDiscoveryRun } from '../src/discovery.mjs'
import { evaluateLoopPolicy } from '../src/loop-policy.mjs'

const T0 = Date.UTC(2026, 11, 24)
const MIN = 60000
const at = (min) => new Date(T0 + min * MIN).toISOString()
const next = (over) => nextDiscovery({ mode: 'max_throughput', projects: ['turnmesh', 'recoturn'], now: T0, ...over })
const contract = { doneCriteria: [{ id: 'C1', text: 'works' }], writeScope: ['src/'], size: { files: 1, lines: 10 } }
const stories = [{ id: 'A', status: 'pronta', contract }, { id: 'B', status: 'pronta' }, { id: 'C', status: 'pronta', contract: { ...contract, writeScope: ['*'] } }]
const run = { loop: 'bug_hunt', project: 'turnmesh', looked: ['src/a.mjs'], filed: ['A'] }

test('an idle queue is always given work, across every loop and project, for a whole day', () => {
  const runs = []
  for (let min = 0; min < 24 * 60; min += 10) {
    const now = T0 + min * MIN
    const discovery = next({ runs, now, lastActivityAt: at(0) })
    const p = evaluateLoopPolicy({ discovery, retroDue: false, now })
    assert.equal(p.action, 'run_discovery', `minute ${min}`)
    runs.push({ loop: p.loop, project: p.project, filed: [], at: at(min) })
  }
  assert.equal(new Set(runs.map((r) => `${r.loop} ${r.project}`)).size, DISCOVERY_LOOPS.length * 2)
})

test('being told and not doing it comes back as a failure', () => {
  const discovery = next({ lastActivityAt: at(-20) })
  assert.equal(discovery.breach, true)
  const p = evaluateLoopPolicy({ discovery, now: T0 })
  assert.deepEqual([p.action, p.reason, p.idleMinutes], ['run_discovery', 'idle_breach', 20])
  assert.equal(next({ lastActivityAt: at(-19) }).breach, false)
  assert.equal(next({ lastActivityAt: at(-600), active: 1 }).breach, false, 'work is running')
  const allRun = DISCOVERY_LOOPS.map((loop) => ({ loop, project: 'turnmesh', filed: [], at: at(-25) }))
  assert.equal(evaluateLoopPolicy({ discovery: next({ runs: allRun, mode: 'balanced' }), retroDue: true, now: T0 }).reason, 'idle_breach', 'even when no interval has passed')
})

test('discovery runs before the last ready task is taken, and new ambitions wait while there is enough to do', () => {
  const ready = [{ id: 'A' }]
  assert.equal(evaluateLoopPolicy({ readyTasks: ready, discovery: next({ ready: 1 }), now: T0 }).action, 'run_discovery')
  const recent = DISCOVERY_LOOPS.map((loop) => ({ loop, project: 'turnmesh', filed: ['A'], at: at(-5) }))
  assert.equal(evaluateLoopPolicy({ readyTasks: ready, discovery: next({ ready: 1, runs: recent }), now: T0 }).action, 'dispatch_ready')
  assert.equal(next({ ready: 5, runs: recent }), null)
  const busy = (over) => evaluateLoopPolicy({ activeTasks: [{ id: 'X', startedAt: at(-1) }], discovery: next({ active: 1 }), now: T0, ...over }).action
  assert.equal(busy({ maxActive: 2 }), 'run_discovery', 'a slot is free')
  assert.equal(busy({ maxActive: 1 }), 'monitor_active')
  assert.equal(busy({ maxActive: 2, activeTasks: [{ id: 'D', kind: 'discovery', startedAt: at(-1) }] }), 'monitor_active', 'one at a time')
  assert.equal(busy({ activeTasks: [{ id: 'D', kind: 'discovery', startedAt: at(-60) }] }), 'diagnose_stale', 'a stuck one is noticed')
  assert.equal(next({ ready: 5, runs: recent.map((r) => (r.loop === 'proactive_horizon' ? { ...r, at: at(-999) } : r)) }), null)
  assert.equal(next({ ready: 5, runs: recent.map((r) => (r.loop === 'bug_hunt' ? { ...r, at: at(-999) } : r)) }).loop, 'bug_hunt')
})

test('runs that find nothing ask for a wider search, and a freeze still looks for bugs only', () => {
  const empty = [1, 2, 3].map((n) => ({ loop: 'bug_hunt', project: 'turnmesh', filed: [], at: at(-n) }))
  assert.equal(next({ runs: empty }).widen, true)
  assert.equal(next({ runs: empty.slice(1) }).widen, false)
  assert.equal(next({ runs: [...empty, { loop: 'bug_hunt', project: 'turnmesh', filed: ['A'], at: at(0) }] }).widen, false)
  assert.equal(next({ mode: 'release_freeze' }).loop, 'bug_hunt')
  assert.equal(next({ mode: 'release_freeze', runs: empty }).loop, 'bug_hunt')
  assert.throws(() => next({ projects: [] }), /at least one project/)
})

test('a run counts only with startable work or a reason', () => {
  assert.deepEqual(validateDiscoveryRun(run, stories), [])
  assert.deepEqual(validateDiscoveryRun({ ...run, filed: [], nothingBecause: 'no defect reproduced' }, stories), [])
  assert.match(validateDiscoveryRun({ ...run, filed: [] }, stories)[0], /nothingBecause/)
  assert.match(validateDiscoveryRun({ ...run, filed: ['Z'] }, stories)[0], /not in the roadmap/)
  assert.match(validateDiscoveryRun({ ...run, filed: ['B'] }, stories)[0], /no contract/)
  assert.match(validateDiscoveryRun({ ...run, filed: ['C'] }, stories)[0], /wildcards/)
  const with_ = (over) => validateDiscoveryRun(run, [{ id: 'A', status: 'pronta', contract, ...over }])[0]
  for (const status of ['concluida', 'bloqueada', 'em_curso', undefined]) assert.match(with_({ status }), /not ready to start/)
  assert.match(with_({ contract: { ...contract, size: { files: 50, lines: 5000 } } }), /could not start \(split\)/)
  assert.match(validateDiscoveryRun(run, stories, [run])[0], /earlier run/)
  assert.match(validateDiscoveryRun({ ...run, looked: [] }, stories)[0], /looked/)
  assert.equal(validateDiscoveryRun(null, stories).length, 4)
})

test('discovery-record writes the run only for the session that holds the lease', () => {
  const dir = mkdtempSync(join(tmpdir(), 'discovery-'))
  try {
    writeFileSync(join(dir, 'roadmap.json'), JSON.stringify({ stories }))
    writeFileSync(join(dir, 'last-availability.json'), JSON.stringify({ coordinator: { current: 'claude', token: 'T' } }))
    const cli = (r, token) => spawnSync(process.execPath, [fileURLToPath(new URL('../src/cli.mjs', import.meta.url)), 'discovery-record', dir, JSON.stringify(r), join(dir, 'roadmap.json')], { encoding: 'utf8', env: { ...process.env, TM_LEASE: token } }).status
    assert.equal(cli(run, 'old'), 3)
    assert.equal(cli({ ...run, filed: ['Z'] }, 'T'), 1)
    assert.equal(cli(run, 'T'), 0)
    assert.equal(cli(run, 'T'), 1, 'the same story again')
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    assert.deepEqual(events.map((e) => [e.type, e.loop, e.filed]), [['discovery_run', 'bug_hunt', ['A']]])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('nextDiscovery includes routine only when routines are passed, rotating by weights', () => {
  const routines = [
    { id: 'bh-1', loop: 'bug_hunt', title: 'First', do: 'd', done: 'x', weight: 1, maxMinutes: 15 },
    { id: 'bh-2', loop: 'bug_hunt', title: 'Second', do: 'd', done: 'x', weight: 2, maxMinutes: 15 }
  ]
  assert.equal('routine' in next({}), false)
  const opts = { mode: 'release_freeze', projects: ['turnmesh'], routines }
  const first = next(opts)
  assert.equal(first.routine.id, 'bh-1')
  const second = next({ ...opts, runs: [{ loop: 'bug_hunt', project: 'turnmesh', routine: 'bh-1', at: at(-1) }] })
  assert.equal(second.routine.id, 'bh-2')
  assert.equal(next({ ...opts, routines: [] }).routine, null)
})

test('discovery budget blocks only while other work is ready and outerShare meets the mode cap', () => {
  assert.deepEqual(OUTER_SHARE, { max_throughput: 0.3, balanced: 0.2, lean_conserve: 0.1, research_only: 1, release_freeze: 0.1 })
  assert.equal(next({ mode: 'balanced', outerShare: 0.2, priorityReady: true }), null)
  assert.equal(next({ mode: 'lean_conserve', outerShare: 0.15, priorityReady: true }), null)
  assert.ok(next({ mode: 'balanced', outerShare: 0.19, priorityReady: true }))
  assert.ok(next({ mode: 'research_only', outerShare: 0.9, priorityReady: true }))
  assert.equal(next({ mode: 'research_only', outerShare: 1, priorityReady: true }), null)
  // Without ready work or with unknown share, discovery is never blocked.
  assert.ok(next({ mode: 'lean_conserve', outerShare: 1, priorityReady: false }))
  assert.ok(next({ mode: 'lean_conserve', outerShare: 1 }))
  assert.ok(next({ mode: 'lean_conserve', outerShare: null, priorityReady: true }))
  assert.ok(next({ mode: 'lean_conserve', outerShare: Number.NaN, priorityReady: true }))
})

test('validateDiscoveryRun checks routine against the loop catalog and recordDiscovery stores routine or null', () => {
  const catalog = [
    { id: 'bh-1', loop: 'bug_hunt', title: 'Bug', do: 'd', done: 'x', weight: 1, maxMinutes: 15 },
    { id: 'ph-1', loop: 'proactive_horizon', title: 'Horizon', do: 'd', done: 'x', weight: 1, maxMinutes: 20 }
  ]
  assert.deepEqual(validateDiscoveryRun({ ...run, routine: 'bh-1' }, stories, [], catalog), [])
  assert.match(validateDiscoveryRun({ ...run, routine: 'ph-1' }, stories, [], catalog)[0], /not a routine of bug_hunt/)
  assert.match(validateDiscoveryRun({ ...run, routine: 'missing' }, stories, [], catalog)[0], /not a routine of bug_hunt/)
  assert.match(validateDiscoveryRun({ ...run, routine: '   ' }, stories, [], catalog)[0], /routine/)
  assert.deepEqual(validateDiscoveryRun({ ...run, routine: null }, stories, []), [])

  const dir = mkdtempSync(join(tmpdir(), 'discovery-routine-'))
  try {
    writeFileSync(join(dir, 'last-availability.json'), JSON.stringify({ coordinator: { current: 'claude', token: 'T' } }))
    const ev = recordDiscovery(dir, run, { stories, token: 'T', now: () => at(0) })
    assert.equal(ev.routine, null)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
