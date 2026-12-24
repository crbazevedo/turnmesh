import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadRoutines, nextRoutine, ROUTINE_LOOPS, validateRoutines } from '../src/routines.mjs'

const T0 = Date.UTC(2026, 11, 24, 12, 0, 0)
const DAY = 24 * 60 * 60 * 1000
const iso = (ms) => new Date(ms).toISOString()

const makeRoutine = (id, loop, extra = {}) => ({
  id, loop, title: `Title ${id}`, do: `Do ${id}.`, done: `Done ${id}.`, weight: 1, maxMinutes: 15, ...extra
})
const minimalDoc = () => ({
  schema: 'routines.v1',
  routines: ROUTINE_LOOPS.map((loop, i) => makeRoutine(`r-${i + 1}`, loop))
})

test('shipped catalog is valid, kebab-case, and covers all 28 routines across all loops', () => {
  const raw = JSON.parse(readFileSync(new URL('../kb/routines.json', import.meta.url), 'utf8'))
  assert.equal(raw.schema, 'routines.v1')
  assert.deepEqual(validateRoutines(raw), [])
  const routines = loadRoutines()
  assert.equal(routines.length, 28)
  for (const r of routines) assert.match(r.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  for (const loop of ROUTINE_LOOPS) assert.ok(routines.some((r) => r.loop === loop))
})

test('validateRoutines and loadRoutines refuse every invalid rule', (t) => {
  const clone = (fn) => { const d = minimalDoc(); fn(d); return validateRoutines(d) }
  assert.ok(validateRoutines(null).length > 0)
  assert.ok(clone((d) => { d.schema = 'routines.v2' }).length > 0)
  assert.ok(clone((d) => { d.routines[0].loop = 'job_shop' }).length > 0)
  assert.ok(clone((d) => { d.routines[1].id = d.routines[0].id }).length > 0)
  for (const key of ['id', 'title', 'do', 'done']) {
    assert.ok(clone((d) => { d.routines[0][key] = '   ' }).length > 0, `blank ${key}`)
  }
  for (const badW of [0, 4, 1.5, '2']) {
    assert.ok(clone((d) => { d.routines[0].weight = badW }).length > 0, `weight ${badW}`)
  }
  for (const badM of [4, 121, 10.5, '30']) {
    assert.ok(clone((d) => { d.routines[0].maxMinutes = badM }).length > 0, `maxMinutes ${badM}`)
  }
  for (const loop of ROUTINE_LOOPS) {
    assert.ok(clone((d) => { d.routines = d.routines.filter((r) => r.loop !== loop) }).length > 0, `missing ${loop}`)
  }

  const dir = mkdtempSync(join(tmpdir(), 'turnmesh-routines-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const badPath = join(dir, 'bad.json')
  const bad = minimalDoc()
  bad.routines[0].weight = 9
  writeFileSync(badPath, JSON.stringify(bad))
  assert.throws(() => loadRoutines(badPath), /weight/)
})

test('every routine of each loop in the shipped catalog is reached within a bounded number of turns', () => {
  const routines = loadRoutines()
  for (const loop of ROUTINE_LOOPS) {
    const inLoop = routines.filter((r) => r.loop === loop)
    const bound = inLoop.reduce((sum, r) => sum + r.weight, 0)
    const runs = []
    const seen = new Set()
    for (let turn = 0; turn < bound; turn += 1) {
      const picked = nextRoutine({ loop, project: 'turnmesh', runs, routines, now: T0 + turn * 60_000 })
      assert.ok(picked)
      seen.add(picked.id)
      runs.push({ loop, project: 'turnmesh', routine: picked.id, at: iso(T0 + turn * 60_000) })
    }
    assert.equal(seen.size, inLoop.length, `${loop} reached all routines within ${bound} turns`)
  }
  assert.equal(nextRoutine({ loop: 'unknown_loop', project: 'turnmesh', routines, now: T0 }), null)
})

test('weights give proportional turns, break ties properly, ignore unknown routines, and never mutate input', () => {
  const routines = Object.freeze([
    Object.freeze(makeRoutine('w3', 'bug_hunt', { weight: 3 })),
    Object.freeze(makeRoutine('w2', 'bug_hunt', { weight: 2 })),
    Object.freeze(makeRoutine('w1', 'bug_hunt', { weight: 1 }))
  ])
  const runs = [Object.freeze({ loop: 'bug_hunt', project: 'p1', routine: 'deleted-routine', at: iso(T0 - 1000) })]
  const counts = { w3: 0, w2: 0, w1: 0 }
  for (let i = 0; i < 18; i += 1) {
    const frozenRuns = Object.freeze(runs.slice())
    const picked = nextRoutine({ loop: 'bug_hunt', project: 'p1', runs: frozenRuns, routines, now: T0 + i * 1000 })
    counts[picked.id] += 1
    runs.push(Object.freeze({ loop: 'bug_hunt', project: 'p1', routine: picked.id, at: iso(T0 + i * 1000) }))
  }
  assert.deepEqual(counts, { w3: 9, w2: 6, w1: 3 })

  // Tie-break: oldest last run wins, then catalog order
  const eq = [makeRoutine('first', 'bug_hunt', { weight: 1 }), makeRoutine('second', 'bug_hunt', { weight: 1 })]
  assert.equal(nextRoutine({ loop: 'bug_hunt', project: 'p1', runs: [], routines: eq, now: T0 }).id, 'first')
  const olderSecond = [
    { loop: 'bug_hunt', project: 'p1', routine: 'second', at: iso(T0 - 5000) },
    { loop: 'bug_hunt', project: 'p1', routine: 'first', at: iso(T0 - 2000) }
  ]
  assert.equal(nextRoutine({ loop: 'bug_hunt', project: 'p1', runs: olderSecond, routines: eq, now: T0 }).id, 'second')
})

test('projects take turns independently and runs outside the window do not count', () => {
  const routines = [makeRoutine('a', 'bug_hunt', { weight: 1 }), makeRoutine('b', 'bug_hunt', { weight: 1 })]
  const runs = [
    { loop: 'bug_hunt', project: 'alpha', routine: 'a', at: iso(T0 - 1000) },
    { loop: 'bug_hunt', project: 'alpha', routine: 'a', at: iso(T0 - 500) }
  ]
  assert.equal(nextRoutine({ loop: 'bug_hunt', project: 'alpha', runs, routines, now: T0 }).id, 'b')
  assert.equal(nextRoutine({ loop: 'bug_hunt', project: 'beta', runs, routines, now: T0 }).id, 'b', 'never run anywhere goes first')
  const both = [...runs, { loop: 'bug_hunt', project: 'alpha', routine: 'b', at: iso(T0 - 100) }]
  assert.equal(nextRoutine({ loop: 'bug_hunt', project: 'beta', runs: both, routines, now: T0 }).id, 'a', 'then each project has its own turns')

  const aged = [
    { loop: 'bug_hunt', project: 'p1', routine: 'a', at: iso(T0 - 7 * DAY - 1) },
    { loop: 'bug_hunt', project: 'p1', routine: 'a', at: iso(T0 - 8 * DAY) },
    { loop: 'bug_hunt', project: 'p1', routine: 'b', at: iso(T0 - 7 * DAY) }
  ]
  assert.equal(nextRoutine({ loop: 'bug_hunt', project: 'p1', runs: aged, routines, now: T0 }).id, 'a')
  const neverRunVsOld = [{ loop: 'bug_hunt', project: 'p1', routine: 'a', at: iso(T0 - 10 * DAY) }]
  assert.equal(nextRoutine({ loop: 'bug_hunt', project: 'p1', runs: neverRunVsOld, routines, now: T0 }).id, 'b')
})

test('picking over the shipped catalog covers every routine before any repeats, across projects', () => {
  const routines = loadRoutines()
  const projects = ['a', 'b', 'c']
  for (const loop of ROUTINE_LOOPS) {
    const size = routines.filter((r) => r.loop === loop).length
    const runs = []
    for (let turn = 0; turn < size; turn += 1) {
      // Far apart, so earlier runs leave the window and must still count as having run.
      const now = T0 + turn * 8 * DAY
      const project = projects[turn % projects.length]
      const picked = nextRoutine({ loop, project, runs, routines, now })
      runs.push({ loop, project, routine: picked.id, at: iso(now) })
    }
    assert.equal(new Set(runs.map((r) => r.routine)).size, size, loop)
  }
})
