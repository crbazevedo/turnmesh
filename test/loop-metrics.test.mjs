import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { measureLoops } from '../src/loop-metrics.mjs'

const NOW = Date.UTC(2026, 11, 24, 12, 0)
const MIN = 60000
const at = (min) => new Date(NOW + min * MIN).toISOString()

test('time splits discovery vs inner spans, clips to window, counts parallel work, and handles zero totals', () => {
  const empty = measureLoops({ events: [], now: NOW })
  assert.deepEqual(empty.time, { outerMinutes: 0, innerMinutes: 0, outerShare: null, ratio: null })

  const events = [
    { type: 'task_added', at: at(-100), task: { id: 'd1', kind: 'code' } },
    { type: 'task_added', at: at(-95), task: { id: 'd1', kind: 'discovery' } }, // latest kind wins
    { type: 'task_added', at: at(-95), task: { id: 'c1', kind: 'code' } },
    { type: 'task_added', at: at(-95), task: { id: 'c2' } },
    // d1 starts before window (-60) and closes at -45 -> 15m inside window
    { type: 'task_dispatched', taskId: 'd1', at: at(-75) },
    { type: 'task_completed', taskId: 'd1', at: at(-45) },
    // c1 opens at -50, kept open by em_curso at -40, closed by second dispatch at -30 -> 20m, then open to -10 -> 20m
    { type: 'task_dispatched', taskId: 'c1', at: at(-50) },
    { type: 'task_status', taskId: 'c1', status: 'em_curso', at: at(-40) },
    { type: 'task_dispatched', taskId: 'c1', at: at(-30) },
    { type: 'task_status', taskId: 'c1', status: 'bloqueada', at: at(-10) },
    // c2 runs in parallel from -20 to now -> 20m
    { type: 'task_dispatched', taskId: 'c2', at: at(-20) }
  ]
  const res = measureLoops({ events, windowMs: 60 * MIN, now: NOW })
  assert.deepEqual(res.time, { outerMinutes: 15, innerMinutes: 60, outerShare: 15 / 75, ratio: 15 / 60 })

  const outerOnly = measureLoops({
    events: [
      { type: 'task_added', at: at(-20), task: { id: 'd', kind: 'discovery' } },
      { type: 'task_dispatched', taskId: 'd', at: at(-15) }
    ],
    now: NOW
  })
  assert.deepEqual(outerOnly.time, { outerMinutes: 15, innerMinutes: 0, outerShare: 1, ratio: null })
})

test('backlog computes fill percentages per project and overall, keeping missing samples null', () => {
  const none = measureLoops({ events: [], samples: [], projects: ['turnmesh', 'recoturn'], now: NOW })
  assert.deepEqual(none.backlog, {
    turnmesh: { ready: null, fillPct: null, avgFillPct: null },
    recoturn: { ready: null, fillPct: null, avgFillPct: null },
    overall: { ready: null, fillPct: null, avgFillPct: null }
  })

  const samples = [
    { at: at(-2000), ready: { turnmesh: 0, recoturn: 0 } }, // outside 24h window
    { at: at(-60), ready: { turnmesh: 1, recoturn: 3 } }, // 50%, 100% -> overall 75
    { at: at(-10), ready: { turnmesh: 2 } }, // recoturn missing (not 0!): 100%, null -> overall 100
    { at: at(30), ready: { turnmesh: 0, recoturn: 0 } }, // future, ignored
    { at: 'bad-date', ready: { turnmesh: 0 } } // unreadable, ignored
  ]
  const res = measureLoops({ events: [], samples, projects: ['turnmesh', 'recoturn'], target: 2, now: NOW })
  assert.deepEqual(res.backlog, {
    turnmesh: { ready: 2, fillPct: 100, avgFillPct: 75 },
    recoturn: { ready: null, fillPct: null, avgFillPct: 100 },
    overall: { ready: 2, fillPct: 100, avgFillPct: 88 }
  })
})

test('alwaysOn tracks stops across the whole log, respects open tasks up to hardStopMs, and flags current stop', () => {
  assert.deepEqual(measureLoops({ events: [], now: NOW }).alwaysOn, {
    currentRunMinutes: null, longestRunMinutes: null, lastStopAt: null, lastStopMinutes: null, stops: 0
  })

  // Gap of 40m (> 20m stopMs, <= 60m hardStopMs) while task t1 is open is NOT a stop.
  const hiddenStop = measureLoops({
    events: [
      { type: 'task_dispatched', taskId: 't1', at: at(-50) },
      { type: 'task_completed', taskId: 't1', at: at(-10) }
    ],
    windowMs: 20 * MIN,
    stopMs: 20 * MIN,
    hardStopMs: 60 * MIN,
    now: NOW
  })
  assert.deepEqual(hiddenStop.alwaysOn, {
    currentRunMinutes: 50, longestRunMinutes: 50, lastStopAt: null, lastStopMinutes: null, stops: 0
  })

  // Hard stop (> 60m) even with open task + idle stop (> 20m) + current gap to now is a stop.
  const multi = measureLoops({
    events: [
      { type: 'note', at: at(-200) },
      { type: 'task_dispatched', taskId: 't1', at: at(-190) },
      { type: 'task_completed', taskId: 't1', at: at(-120) }, // 70m > 60m hardStopMs (stop 1 at -190, 70m)
      { type: 'note', at: at(-100) }, // 20m gap == stopMs, NOT a stop
      { type: 'note', at: at(-80) }, // 20m gap, run from -120 to -80 = 40m
      { type: 'note', at: at(-30) } // 50m gap > stopMs (stop 2 at -80, 50m); final gap 30m > stopMs (stop 3 at -30, 30m)
    ],
    stopMs: 20 * MIN,
    hardStopMs: 60 * MIN,
    now: NOW
  })
  assert.deepEqual(multi.alwaysOn, {
    currentRunMinutes: 0,
    longestRunMinutes: 40,
    lastStopAt: at(-30),
    lastStopMinutes: 30,
    stops: 3
  })
})

test('measureLoops ignores future/unreadable events and never mutates inputs', () => {
  const events = Object.freeze([
    Object.freeze({ type: 'task_added', at: at(-30), task: Object.freeze({ id: 'a', kind: 'code' }) }),
    Object.freeze({ type: 'task_dispatched', taskId: 'a', at: at(-20) }),
    Object.freeze({ type: 'task_dispatched', taskId: 'future', at: at(10) }),
    Object.freeze({ type: 'task_dispatched', taskId: 'bad', at: 'not-a-date' })
  ])
  const samples = Object.freeze([Object.freeze({ at: at(-5), ready: Object.freeze({ turnmesh: 1 }) })])
  const projects = Object.freeze(['turnmesh'])
  const out = measureLoops({ events, samples, projects, now: NOW })
  assert.equal(out.time.innerMinutes, 20)
  assert.equal(out.backlog.turnmesh.fillPct, 50)
})

test('loop-metrics CLI reads events, options and --hours, and fails without log path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'loop-metrics-'))
  const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
  try {
    const log = join(dir, 'events.jsonl')
    const now = Date.now()
    const iso = (m) => new Date(now + m * MIN).toISOString()
    writeFileSync(log, [
      { seq: 1, type: 'task_added', at: iso(-30), task: { id: 'd1', kind: 'discovery' } },
      { seq: 2, type: 'task_dispatched', taskId: 'd1', at: iso(-20) },
      { seq: 3, type: 'task_completed', taskId: 'd1', at: iso(-10) }
    ].map((e) => JSON.stringify(e)).join('\n') + '\n')

    const opts = JSON.stringify({ projects: ['turnmesh'], target: 2, samples: [{ at: iso(-5), ready: { turnmesh: 1 } }] })
    const ok = spawnSync(process.execPath, [cli, 'loop-metrics', log, opts, '--hours', '1'], { encoding: 'utf8' })
    assert.equal(ok.status, 0, ok.stderr)
    const parsed = JSON.parse(ok.stdout)
    assert.equal(parsed.time.outerMinutes, 10)
    assert.equal(parsed.backlog.turnmesh.fillPct, 50)
    assert.equal(parsed.alwaysOn.stops, 0)

    const bad = spawnSync(process.execPath, [cli, 'loop-metrics'], { encoding: 'utf8' })
    assert.notEqual(bad.status, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
