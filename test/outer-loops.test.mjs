import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateOuterLoops, LOOP_DEFINITIONS, PRESET_MODES, resolveOuterLoops } from '../src/outer-loops.mjs'

test('resolveOuterLoops exposes all 5 loops with sources, sinks, and user overrides', () => {
  const resolved = resolveOuterLoops('balanced', { proactive_horizon: { intervalSec: 600 } })
  assert.equal(resolved.mode, 'balanced')
  assert.equal(Object.keys(resolved.loops).length, Object.keys(LOOP_DEFINITIONS).length)
  assert.equal(resolved.loops.proactive_horizon.intervalSec, 600)
  assert.ok(resolved.loops.job_shop.sources.includes('ready_tasks'))
  assert.ok(resolved.loops.reporting.sinks.includes('muse_notify'))
})

test('preset modes disable appropriate loops deterministically', () => {
  assert.equal(PRESET_MODES.research_only.job_shop.enabled, false)
  assert.equal(PRESET_MODES.research_only.proactive_horizon.enabled, true)
  assert.equal(PRESET_MODES.release_freeze.proactive_horizon.enabled, false)
  assert.equal(PRESET_MODES.release_freeze.self_improve.enabled, false)
})

test('evaluateOuterLoops fires multiple independent clocks in parallel and computes nextDelayMs', () => {
  const now = Date.parse('2026-12-23T22:00:00.000Z')
  const res = evaluateOuterLoops({
    mode: 'balanced',
    now,
    lastRunAt: {
      job_shop: now - 35_000,         // due (30s)
      proactive_horizon: now - 60_000, // not due (30m)
      planning_rituals: now - 60_000,  // not due (2h)
      self_improve: now - 60_000,      // not due (24h)
      reporting: now - 2_000_000       // due (30m)
    }
  })

  const ids = res.due.map((d) => d.id).sort()
  assert.deepEqual(ids, ['job_shop', 'reporting'])
  assert.equal(res.nextDelayMs, 0)

  const idle = evaluateOuterLoops({
    mode: 'max_throughput',
    now,
    lastRunAt: {
      job_shop: now - 2_000,
      proactive_horizon: now - 2_000,
      planning_rituals: now - 2_000,
      self_improve: now - 2_000,
      reporting: now - 2_000
    }
  })
  assert.equal(idle.due.length, 0)
  assert.equal(idle.nextDelayMs, 8_000)
})
