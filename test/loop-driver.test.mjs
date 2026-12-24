import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readEvents } from '../src/events.mjs'
import { loadDriverState, stepOuterLoopDriver } from '../src/loop-driver.mjs'

test('stepOuterLoopDriver persists lastRunAt, logs fired loops, applies hysteresis, and recomputes nextDelayMs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'turnmesh-driver-'))
  const statePath = join(dir, 'driver.json')
  const logPath = join(dir, 'events.jsonl')
  const t0 = Date.parse('2026-12-23T22:00:00.000Z')

  try {
    const r1 = stepOuterLoopDriver({
      statePath,
      logPath,
      budgets: { a: { available: true }, b: { available: true } },
      backlog: { ready: 0, total: 0 },
      hysteresis: 2,
      now: t0
    })
    assert.equal(r1.mode, 'balanced')
    assert.equal(r1.switched, false)
    assert.equal(r1.recommended, 'research_only')
    assert.ok(r1.fired.includes('job_shop'))
    assert.ok(r1.nextDelayMs > 0)

    const r2 = stepOuterLoopDriver({
      statePath,
      logPath,
      budgets: { a: { available: true }, b: { available: true } },
      backlog: { ready: 0, total: 0 },
      hysteresis: 2,
      now: t0 + 5_000
    })
    assert.equal(r2.mode, 'research_only')
    assert.equal(r2.switched, true)

    const saved = loadDriverState(statePath)
    assert.equal(saved.mode, 'research_only')
    const events = readEvents(logPath)
    assert.ok(events.some((e) => e.type === 'outer_loop.fired'))
    assert.ok(events.some((e) => e.type === 'outer_loop.preset_switched' && e.to === 'research_only'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('stepOuterLoopDriver heals unknown persisted mode, enters release_freeze immediately, isolates callback errors, and normalizes null now', () => {
  const dir = mkdtempSync(join(tmpdir(), 'turnmesh-driver-edge-'))
  const statePath = join(dir, 'driver.json')
  const logPath = join(dir, 'events.jsonl')

  try {
    writeFileSync(statePath, JSON.stringify({ mode: 'nonexistent-mode', lastRunAt: {} }))
    assert.equal(loadDriverState(statePath).mode, 'balanced')

    const res = stepOuterLoopDriver({
      statePath,
      logPath,
      budgets: { a: { available: true }, b: { available: true } },
      backlog: { ready: 1, total: 2, releaseReady: true },
      hysteresis: 3,
      now: null,
      onLoopDue: (loop) => {
        if (loop.id === 'job_shop') throw new Error('boom')
      }
    })
    assert.equal(res.mode, 'release_freeze')
    assert.equal(res.switched, true)
    assert.equal(res.errors.length, 1)
    assert.equal(res.errors[0].loop, 'job_shop')
    assert.ok(!res.fired.includes('job_shop'))
    assert.ok(res.fired.includes('planning_rituals'))
    assert.ok(Date.parse(res.state.updatedAt) > 1_000_000_000_000)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('stepOuterLoopDriver keeps pending gates non-blocking, preserves em_curso continuity, and reports missing env safely', () => {
  const dir = mkdtempSync(join(tmpdir(), 'turnmesh-driver-wd-'))
  const statePath = join(dir, 'driver.json')
  const t0 = Date.parse('2026-12-23T23:00:00.000Z')
  try {
    let seenCtx = null
    const tasks = [
      { id: 'A', status: 'pronta' },
      { id: 'B', status: 'pronta' },
      { id: 'C', status: 'em_curso' }
    ]
    const res = stepOuterLoopDriver({
      statePath,
      budgets: { a: { available: true }, b: { available: true } },
      backlog: { ready: 2, total: 3 },
      tasks,
      pendingGates: [{ id: 'g1', taskIds: ['A'] }],
      env: { SECRET_TOKEN: 'super-secret-value' },
      requiredEnv: ['PANEL'],
      now: t0,
      onLoopDue: (loop, ctx) => {
        if (loop.id === 'job_shop') seenCtx = ctx
      }
    })
    assert.ok(res.fired.includes('job_shop'))
    assert.deepEqual(seenCtx.ready, ['B'])
    assert.deepEqual(seenCtx.gated, ['A'])
    assert.deepEqual(seenCtx.continuing, ['C'])
    assert.deepEqual(res.watchdog.env, { ok: false, missing: ['PANEL'] })
    assert.ok(!JSON.stringify(res.state).includes('super-secret-value'))

    const r2 = stepOuterLoopDriver({
      statePath,
      budgets: { a: { available: true }, b: { available: true } },
      backlog: { ready: 2, total: 3 },
      tasks,
      pendingGates: [{ id: 'g1', taskIds: ['A'] }],
      requiredEnv: ['PANEL'],
      env: { PANEL: 'http://127.0.0.1:8770' },
      now: t0 + 5_000
    })
    assert.deepEqual(r2.watchdog.continuing, ['C'])
    assert.deepEqual(r2.watchdog.env, { ok: true, missing: [] })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a loop whose promise rejects is logged as failed and stays due', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'turnmesh-driver-async-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const [statePath, logPath] = [join(dir, 'driver.json'), join(dir, 'events.jsonl')]
  const saved = () => JSON.parse(readFileSync(statePath, 'utf8'))
  const step = (now, onLoopDue) => stepOuterLoopDriver({ statePath, logPath, now, onLoopDue })
  const fail = (loop) => (loop.id === 'job_shop' ? Promise.reject(new Error('late')) : Promise.resolve())
  const t0 = Date.parse('2026-12-24T01:00:00Z')
  const day = 24 * 3600 * 1000

  const first = step(t0, fail)
  assert.ok(first.fired.includes('job_shop'), 'the step does not wait')
  assert.deepEqual(await first.settled, [{ loop: 'job_shop', error: 'late' }])
  assert.equal('job_shop' in saved().lastRunAt, false)
  assert.ok('reporting' in saved().lastRunAt, 'the others keep their run')
  assert.deepEqual([saved().watchdog.errors, saved().watchdog.fired.includes('job_shop'), 'job_shop' in first.state.lastRunAt], [['job_shop'], false, false])
  assert.equal(readEvents(logPath).filter((e) => e.type === 'outer_loop.error' && e.loop === 'job_shop' && e.error === 'late').length, 1)

  const second = step(t0 + 1000, () => Promise.resolve())
  assert.deepEqual([second.fired, await second.settled], [['job_shop'], []])
  await step(t0 + day, fail).settled
  assert.equal(saved().lastRunAt.job_shop, new Date(t0 + 1000).toISOString(), 'goes back to its last good run')

  let reject
  const slow = step(t0 + 2 * day, (loop) => (loop.id === 'job_shop' ? new Promise((_, r) => { reject = r }) : undefined))
  step(t0 + 3 * day, null)
  reject(new Error('old'))
  assert.equal((await slow.settled).length, 1)
  assert.equal(saved().lastRunAt.job_shop, new Date(t0 + 3 * day).toISOString(), 'a later run is not undone')

  for (const order of [[0, 1], [1, 0]]) {
    writeFileSync(statePath, '{}')
    const rejects = []
    const hang = (loop) => (loop.id === 'job_shop' ? new Promise((_, r) => { rejects.push(r) }) : undefined)
    const runs = [step(t0, hang), step(t0 + day, hang)]
    for (const i of order) {
      rejects[i](new Error('both fail'))
      await runs[i].settled
    }
    assert.equal('job_shop' in saved().lastRunAt, false, `overlapping failures, order ${order}`)
  }

  writeFileSync(statePath, '{}')
  const broken = step(t0 + 4 * day, fail)
  writeFileSync(statePath, '{broken')
  assert.match((await broken.settled)[0].notSaved, /damaged/)
})

test('a damaged state file stops the step and is kept', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'turnmesh-driver-damaged-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const statePath = join(dir, 'driver.json')
  let fired = 0
  for (const text of ['{"mode":"release_freeze","lastRu', '', 'null', '[]', '3']) {
    writeFileSync(statePath, text)
    assert.throws(() => stepOuterLoopDriver({ statePath, onLoopDue: () => { fired += 1 } }), /damaged/, text)
    assert.equal(readFileSync(statePath, 'utf8'), text)
  }
  assert.equal(fired, 0)
  const cli = spawnSync(process.execPath, ['src/cli.mjs', 'loop', JSON.stringify({ statePath })], { encoding: 'utf8' })
  assert.deepEqual([cli.status, /damaged/.test(cli.stderr), cli.stdout], [1, true, ''])
  rmSync(statePath)
  assert.ok(stepOuterLoopDriver({ statePath }).fired.length > 0, 'a first run needs no file')
})
