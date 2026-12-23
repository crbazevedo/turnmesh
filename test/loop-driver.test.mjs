import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
