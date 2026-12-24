import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateOuterLoops, LOOP_DEFINITIONS, PRESET_MODES, recommendPreset, resolveOuterLoops } from '../src/outer-loops.mjs'

test('resolveOuterLoops exposes all loops with sources, sinks, and user overrides', () => {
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
      bug_hunt: now - 60_000,          // not due (4h)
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
      bug_hunt: now - 2_000,
      planning_rituals: now - 2_000,
      self_improve: now - 2_000,
      reporting: now - 2_000
    }
  })
  assert.equal(idle.due.length, 0)
  assert.equal(idle.nextDelayMs, 8_000)
})

test('resolveOuterLoops and evaluateOuterLoops handle overrides, null safety, clock skew, and unknown modes', () => {
  const reenabled = resolveOuterLoops('research_only', { job_shop: { enabled: true } })
  assert.equal(reenabled.loops.job_shop.enabled, true)
  assert.equal(reenabled.loops.job_shop.intervalSec, PRESET_MODES.balanced.job_shop.intervalSec)

  const nullSafe = evaluateOuterLoops({ mode: 'balanced', overrides: { job_shop: null }, lastRunAt: null, now: 100_000 })
  assert.ok(nullSafe.due.length > 0)

  const skewed = evaluateOuterLoops({ mode: 'balanced', now: 100_000, lastRunAt: { job_shop: 999_999 } })
  assert.equal(skewed.due.some((d) => d.id === 'job_shop'), false)

  assert.throws(() => resolveOuterLoops('release-freeze'), RangeError)
})

test('recommendPreset adapts to harness usage and backlog shape', () => {
  assert.equal(recommendPreset({ budgets: { a: { available: true }, b: { available: true } }, backlog: { ready: 0, total: 0 } }).preset, 'research_only')
  assert.equal(recommendPreset({ budgets: { a: { available: true, window5h: { estimatedPct: 80 } }, b: { available: true, window5h: { estimatedPct: 85 } } }, backlog: { ready: 4, total: 5 } }).preset, 'lean_conserve')
  assert.equal(recommendPreset({ budgets: { a: { available: true, window5h: { estimatedPct: 20 } }, b: { available: true, window5h: { estimatedPct: 30 } } }, backlog: { ready: 4, total: 4 } }).preset, 'max_throughput')
  assert.equal(recommendPreset({ budgets: { a: { available: true }, b: { available: true } }, backlog: { ready: 1, total: 2, releaseReady: true } }).preset, 'release_freeze')
  assert.equal(recommendPreset({ budgets: { a: { available: true }, b: { available: true } }, backlog: { ready: 1, total: 2 } }).preset, 'balanced')
  assert.equal(recommendPreset({ budgets: { live: { available: true }, codex: { available: true, enabled: false } }, backlog: { ready: 4, total: 4 } }).preset, 'lean_conserve')
  assert.equal(recommendPreset({ budgets: { a: { available: true }, b: { available: true } }, backlog: null }).preset, 'research_only')
})
