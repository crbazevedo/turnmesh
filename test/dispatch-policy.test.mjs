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

test('deriveDispatchState derives load/assignedIds and warns on stale, missing timestamp, and unknown harness', async () => {
  const { deriveDispatchState } = await import('../src/dispatch-policy.mjs')
  const now = Date.parse('2026-12-24T01:00:00Z')
  const res = deriveDispatchState({
    items: [
      { id: 'live-1', harness: 'Claude', status: 'em_curso', project: 'turnmesh', updatedAt: now - 60_000 },
      { id: 'stale-1', harness: 'grok', status: 'em_curso', project: 'recoturn', updatedAt: now - 10_000_000 },
      { id: 'nots-1', harness: 'antigravity', status: 'em_curso', project: 'turnmesh' },
      { id: 'unk-1', harness: 'mystery', status: 'em_curso', project: 'turnmesh', updatedAt: now },
      { id: 'done-1', harness: 'claude', status: 'concluida', project: 'turnmesh', updatedAt: now }
    ]
  }, { now })
  assert.deepEqual(res.initialLoad, { claude: 1, antigravity: 1 })
  assert.deepEqual(res.assignedIds.sort(), ['live-1', 'nots-1', 'stale-1', 'unk-1'])
  assert.deepEqual(res.warnings.map((w) => w.reason).sort(), ['no_timestamp', 'stale', 'unknown_harness'])
  assert.throws(() => deriveDispatchState({}), /items: Array/)
})

test('a task already dispatched, in review or in integration is not dispatched again after a restart', async () => {
  const { deriveDispatchState } = await import('../src/dispatch-policy.mjs')
  const now = Date.parse('2026-12-24T01:00:00Z')
  const plan = (status) => {
    const { initialLoad, assignedIds } = deriveDispatchState({ items: [{ id: 'T1', harness: 'claude', status, updatedAt: now - 1000 }] }, { now })
    return [initialLoad, planMultiHarnessDispatch([{ id: 'T1', kind: 'code' }], { initialLoad, assignedIds }).assignments.length]
  }
  for (const status of ['despachada', 'em_curso', 'revisao', 'integracao']) assert.deepEqual(plan(status), [{ claude: 1 }, 0], status)
  const again = deriveDispatchState({ items: [{ id: 'T2', harness: 'claude', status: 'em_curso', updatedAt: now - 10_000_000, startedAt: new Date(now - 60_000).toISOString() }] }, { now })
  assert.deepEqual([again.initialLoad, again.warnings], [{ claude: 1 }, []], 'started again a minute ago')
  for (const status of ['pronta', 'falhou', 'concluida', 'constructor', undefined]) assert.deepEqual(plan(status), [{}, 1], String(status))
})

test('promo harnesses never drain credits on L/XL tasks without explicit allowPromoOverride', () => {
  const plan = planMultiHarnessDispatch(
    [{ id: 'big-L', kind: 'code', effort: 'L' }],
    { initialLoad: { claude: 2, antigravity: 3 } }
  )
  assert.equal(plan.assignments.length, 0)
  assert.equal(plan.unassigned[0].taskId, 'big-L')

  const overridden = planMultiHarnessDispatch(
    [{ id: 'big-L', kind: 'code', effort: 'L', allowPromoOverride: true }],
    { initialLoad: { claude: 2, antigravity: 3 } }
  )
  assert.equal(overridden.assignments[0].harness, 'grok')
})

test('orderTasksByProjectWeight prevents single-project bursts from starving sibling projects (TM-090)', async () => {
  const { orderTasksByProjectWeight } = await import('../src/dispatch-policy.mjs')
  const tasks = [
    { id: 'tm-1', project: 'turnmesh' },
    { id: 'tm-2', project: 'turnmesh' },
    { id: 'tm-3', project: 'turnmesh' },
    { id: 'tm-4', project: 'turnmesh' },
    { id: 'tm-5', project: 'turnmesh' },
    { id: 'rc-1', project: 'recoturn' },
    { id: 'ov-1', project: 'oficina' }
  ]
  const ordered = orderTasksByProjectWeight(tasks)
  assert.deepEqual(ordered.slice(0, 4).map((t) => t.id), ['tm-1', 'tm-2', 'rc-1', 'ov-1'])
})
