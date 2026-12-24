import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_HARNESS_FLEET, planMultiHarnessDispatch } from '../src/dispatch-policy.mjs'

test('planMultiHarnessDispatch spreads work across antigravity, claude, grok, gemini, muse and never codex', () => {
  const plan = planMultiHarnessDispatch([
    { id: 'c1', kind: 'code', effort: 'M' },
    { id: 'r1', kind: 'review', effort: 'S', authorHarness: 'antigravity' },
    { id: 'r2', kind: 'audit', effort: 'S', authorHarness: 'antigravity' },
    { id: 'res1', kind: 'research', effort: 'S' },
    { id: 'p1', kind: 'email', effort: 'S' }
  ])
  assert.equal(plan.unassigned.length, 0)
  const byId = Object.fromEntries(plan.assignments.map((a) => [a.taskId, a]))
  assert.equal(byId.res1.harness, 'gemini')
  assert.equal(byId.p1.harness, 'muse')
  assert.notEqual(byId.r1.harness, 'antigravity')
  assert.notEqual(byId.r2.harness, 'antigravity')
  assert.equal(byId.r1.independentReview, true)
  assert.ok(plan.assignments.every((a) => a.harness !== 'codex'))
  assert.equal(DEFAULT_HARNESS_FLEET.codex.enabled, false)
})

test('planMultiHarnessDispatch respects capacity and prefers claude on effort L', () => {
  const plan = planMultiHarnessDispatch([
    { id: 'arch-L', kind: 'spec', effort: 'L' },
    { id: 's1', kind: 'code', effort: 'S' },
    { id: 's2', kind: 'code', effort: 'S' }
  ])
  const byId = Object.fromEntries(plan.assignments.map((a) => [a.taskId, a]))
  assert.equal(byId['arch-L'].harness, 'claude')
  const used = new Set(plan.assignments.map((a) => a.harness))
  assert.ok(used.size >= 2, 'must spread across multiple harnesses')
})

test('planMultiHarnessDispatch enforces review independence, XL routing, S/M promo allowlist, and assignedIds idempotency', () => {
  // 3 L reviews authored by claude must NEVER self-review while other harnesses have slots
  const reviews = planMultiHarnessDispatch([
    { id: 'rv1', kind: 'review', effort: 'L', authorHarness: 'claude' },
    { id: 'rv2', kind: 'review', effort: 'L', authorHarness: 'claude' },
    { id: 'rv3', kind: 'review', effort: 'L', authorHarness: 'claude' }
  ])
  assert.ok(reviews.assignments.every((a) => a.harness !== 'claude' && a.independentReview === true))

  // XL routes to claude even with 1 active task; unknown effort does NOT get grok promo bonus
  const xl = planMultiHarnessDispatch([
    { id: 'xl-1', kind: 'code', effort: 'XL' },
    { id: 'dup', kind: 'code', effort: 'S' }
  ], { initialLoad: { claude: 1 }, assignedIds: ['dup'] })
  assert.equal(xl.assignments[0].harness, 'claude')
  assert.equal(xl.skipped.length, 1)
  assert.equal(xl.skipped[0].taskId, 'dup')
})
