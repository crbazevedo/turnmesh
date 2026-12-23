import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readEvents } from '../src/events.mjs'
import { loadDriverState, stepOuterLoopDriver } from '../src/loop-driver.mjs'

test('stepOuterLoopDriver persists lastRunAt, logs fired loops, and applies preset hysteresis', () => {
  const dir = mkdtempSync(join(tmpdir(), 'turnmesh-driver-'))
  const statePath = join(dir, 'driver.json')
  const logPath = join(dir, 'events.jsonl')
  const t0 = Date.parse('2026-12-23T22:00:00.000Z')

  try {
    // Tick 1: empty backlog recommends research_only, but hysteresis=2 holds balanced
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

    // Tick 2: same recommendation twice confirms switch to research_only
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
