import test from 'node:test'
import assert from 'node:assert/strict'
import { chooseChunkPolicy } from '../src/budget.mjs'
import { scoreHarness, selectHarness } from '../src/router.mjs'
import { DEFAULT_HARNESS_FLEET, deriveDispatchState, planMultiHarnessDispatch } from '../src/dispatch-policy.mjs'
import { planSlots, usableSlots } from '../src/slots.mjs'
import { planTick } from '../src/scheduler.mjs'
import { planRun } from '../src/run.mjs'

const NOW = Date.parse('2026-12-25T00:00:00Z')
const h = (id, overrides = {}) => ({ id, enabled: true, available: true, capacity: 1, used: 0, left: 60, observedAt: NOW, ...overrides })
const task = (overrides = {}) => ({ id: 'TMR-189-fixture', kind: 'code', effort: 'M', ...overrides })
const outside = { id: 'outside-fixture', available: true, dailyLimit: 1, usedToday: 0 }

// The same ordered synthetic observation feeds both policies; no prefilter
// that would hide differences. No quota percentage is inferred for unknown.
function contexts(rows) {
  const entries = (f) => Object.fromEntries(rows.map((x) => [x.id, f(x)]))
  const used = entries((x) => x.used)
  const budgets = entries((x) => {
    const pct = x.left === null ? null : 100 - x.left
    return { enabled: x.enabled, available: x.available, measured: x.left !== null,
      chunkPolicy: chooseChunkPolicy(x.available, pct), window5h: { estimatedPct: pct }, observedAt: x.observedAt }
  })
  const capacities = entries((x) => x.capacity)
  const fleet = entries((x) => ({ ...DEFAULT_HARNESS_FLEET[x.id], enabled: x.enabled,
    promoCredits: x.promoCredits === true, available: x.available, capacity: x.capacity, headroomPct: x.left, observedAt: x.observedAt }))
  return { router: { budgets, used, capacities, stats: {} }, dispatch: { fleet, initialLoad: used } }
}

function observe(t, rows, externalReviewers = []) {
  const ids = rows.map((x) => x.id)
  const { router, dispatch } = contexts(rows)
  const routerEligible = ids.filter((id) => Number.isFinite(scoreHarness(t, id, {
    budget: router.budgets[id], used: router.used[id], capacity: router.capacities[id]
  })))
  // Dispatcher has no exported eligibility predicate: use its real public
  // API on singleton fleets, deliberately excluding external fallback.
  const dispatchEligible = ids.filter((id) => planMultiHarnessDispatch([t], {
    fleet: { [id]: dispatch.fleet[id] }, initialLoad: dispatch.initialLoad
  }).assignments.length === 1)
  const picked = planMultiHarnessDispatch([t], { ...dispatch, externalReviewers }).assignments[0]
  return { routerEligible, dispatchEligible, router: selectHarness(t, ids, router)?.harness ?? null,
    dispatch: picked?.harness ?? null, external: picked?.external === true,
    independent: picked?.independentReview ?? null }
}

const expected = (r, d, rp, dp, independent = dp === null ? null : false, external = false) =>
  ({ routerEligible: r, dispatchEligible: d, router: rp, dispatch: dp, external, independent })
const a = 'antigravity', c = 'claude', g = 'grok', ge = 'gemini', m = 'muse', cx = 'codex'
const none = expected([], [], null, null)
const both = (id) => expected([id], [id], id, id)
const dispatchOnly = (id) => expected([], [id], null, id)
const routerOnly = (id) => expected([id], [], id, null)
const cases = [
  ['disabled', task(), [h(c, { enabled: false })], none],
  ['full', task(), [h(c, { used: 1 })], none],
  ['zero-capacity', task(), [h(c, { capacity: 0 })], none],
  ['disabled-codex', task(), [h(cx, { enabled: false })], none],
  ['explicit-enabled-codex', task(), [h(cx)], both(cx)],
  ['unknown-S', task({ effort: 'S' }), [h(c, { left: null })], both(c)],
  ['unknown-M', task(), [h(c, { left: null })], both(c)],
  ['unknown-L', task({ effort: 'L' }), [h(c, { left: null })], dispatchOnly(c)],
  ['known-unavailable', task(), [h(c, { available: false, left: null })], none],
  ['exhausted', task({ effort: 'S' }), [h(c, { left: 0 })], dispatchOnly(c)],
  ['reserve-8', task({ effort: 'S' }), [h(c, { left: 8 })], dispatchOnly(c)],
  ['reserve-9', task({ effort: 'S' }), [h(c, { left: 9 })], dispatchOnly(c)],
  ['router-stop-10', task({ effort: 'S' }), [h(c, { left: 10 })], dispatchOnly(c)],
  ['router-open-11', task({ effort: 'S' }), [h(c, { left: 11 })], both(c)],
  ['chunk-S-not-M', task(), [h(c, { left: 25 })], dispatchOnly(c)],
  ['gemini-code', task(), [h(ge)], none],
  ['muse-code', task(), [h(m)], none],
  ['muse-email', task({ kind: 'email' }), [h(m)], both(m)],
  ['gemini-review', task({ kind: 'review' }), [h(ge)], both(ge)],
  ['claude-image-fallback', task({ kind: 'image' }), [h(c)], none],
  ['unsupported-kind', task({ kind: 'fixture_unknown' }), [h(c)], none],
  ['grok-audit', task({ kind: 'audit' }), [h(g)], dispatchOnly(g)],
  ['promo-L', task({ effort: 'L' }), [h(g, { promoCredits: true })], routerOnly(g)],
  ['promo-L-override', task({ effort: 'L', allowPromoOverride: true }), [h(g, { promoCredits: true })], both(g)],
  ['review-author-preference', task({ kind: 'review', authorHarness: c, homeHarness: c }), [h(c), h(a)],
    expected([c, a], [a], c, a, true)],
  ['review-self-only', task({ kind: 'review', authorHarness: c }), [h(c)], routerOnly(c)],
  ['review-exhausted-independent', task({ kind: 'review', authorHarness: c, effort: 'S' }), [h(c), h(a, { left: 0 })],
    expected([c], [a], c, a, true)],
  ['review-unknown-no-pressure', task({ kind: 'review', authorHarness: c, effort: 'S' }), [h(a, { left: null })],
    expected([a], [a], a, a, true), [outside]],
  ['review-reserve-24', task({ kind: 'review', authorHarness: c, effort: 'S' }), [h(a, { left: 24 })],
    expected([a], [a], a, outside.id, true, true), [outside]],
  ['review-reserve-25', task({ kind: 'review', authorHarness: c, effort: 'S' }), [h(a, { left: 25 })],
    expected([a], [a], a, a, true), [outside]],
  ['review-exhausted-opt-in', task({ kind: 'review', authorHarness: c, effort: 'S' }), [h(a, { left: 0 })],
    expected([], [a], null, outside.id, true, true), [outside]],
  ['review-disabled-full-fallback', task({ kind: 'review', authorHarness: c, effort: 'S' }), [h(a, { used: 1 }), h(g, { enabled: false })],
    expected([], [], null, outside.id, true, true), [outside]],
  ['review-outside-limit', task({ kind: 'review', authorHarness: c, effort: 'S' }), [h(a, { left: 0 })],
    expected([], [a], null, a, true), [{ ...outside, usedToday: 1 }]],
  ['ranking-affinity-vs-order', task({ homeHarness: c }), [h(g), h(c)], expected([g, c], [g, c], c, g)]
]
for (const [name, t, rows, want, reviewers] of cases) {
  test('TMR-189 matrix: ' + name, () => assert.deepEqual(observe(t, rows, reviewers), want))
}

test('TMR-189 permutation: fixed order repeatable, reverse equal-score order reverses both picks', () => {
  for (const ids of [[a, c], [c, a]]) {
    const rows = ids.map((id) => h(id))
    const got = observe(task(), rows)
    assert.deepEqual(got, expected(ids, ids, ids[0], ids[0]))
    assert.deepEqual(observe(task(), rows), got)
  }
})

test('TMR-189 stale inputs: quota observation age is not consumed; stale task load is separate', () => {
  for (const left of [null, 0, 60]) {
    const fresh = observe(task(), [h(c, { left })])
    assert.deepEqual(observe(task(), [h(c, { left, observedAt: NOW - 86400000 })]), fresh)
  }
  const { initialLoad, assignedIds, warnings } = deriveDispatchState({ items: [
    { id: 'stale', harness: c, status: 'em_curso', updatedAt: NOW - 86400000 },
    { id: 'unknown-time', harness: a, status: 'em_curso' }
  ] }, { now: NOW })
  assert.deepEqual(initialLoad, { [a]: 1 })
  assert.deepEqual(assignedIds, ['stale', 'unknown-time'])
  assert.deepEqual(warnings.map((w) => w.reason), ['stale', 'no_timestamp'])
})

test('TMR-189 outside fallback: opt-in daily limit is consumed within a batch', () => {
  const t = task({ kind: 'review', authorHarness: c })
  const { dispatch } = contexts([h(c, { capacity: 2 })])
  const plan = planMultiHarnessDispatch([t, { ...t, id: 'second' }], { ...dispatch, externalReviewers: [outside] })
  assert.deepEqual(plan.assignments.map((p) => [p.harness, p.independentReview, p.external === true]),
    [[outside.id, true, true]])
  assert.deepEqual(plan.unassigned.map(x => x.taskId), ['second'])
})

test('TMR-189 slot boundary: managed prefilter differs from raw dispatch and router', () => {
  for (const [left, available, billsPastPlan, slots, reason] of [
    [0, true, false, 0, 'quota_low'], [8, true, false, 0, 'quota_low'],
    [9, true, false, 1, null], [10, true, false, 1, null], [11, true, false, 1, null],
    [null, false, false, 0, 'unavailable'], [null, true, true, 0, 'could_bill'], [null, true, false, 1, null]
  ]) {
    const live = { enabled: true, available, headroomPct: left, billsPastPlan, capacity: 1 }
    assert.deepEqual(usableSlots(live, NOW), { slots, reason })
    const result = planSlots({ ready: [task({ effort: 'S' })], harnesses: { [c]: live }, requireContracts: false, now: NOW })
    assert.equal(result.assignments[0]?.harness ?? null, slots ? c : null)
  }
})

test('TMR-189 scheduler bridge: planTick consumes the actual router choice, not the dispatcher', () => {
  for (const left of [0, 10, 11, 60]) {
    const rows = [h(c, { left })]
    const t = task({ effort: 'S', status: 'pronta', dependsOn: [], archetypeMatch: { fixture: true } })
    const { router } = contexts(rows)
    const tick = planTick({ tasks: [t], stats: {} }, {
      harnesses: [c], capacity: router.capacities, adaptiveChunking: false
    }, { budgets: router.budgets, now: NOW })
    assert.equal(tick.emitted.find((e) => e.type === 'task_dispatched')?.harness ?? null, observe(t, rows).router)
  }
})

test('TMR-189 standalone domain: explicit tools, S/M/L and no author metadata', () => {
  const input = { tools: { codex: { bin: 'fixture', args: ['{prompt}'] } }, tasks: [{ ...task(), prompt: 'fixture only' }] }
  const plan = (x) => planRun(x, { find: () => 'fixture-program' })
  assert.equal(plan(input).ok, true)
  assert.equal(plan({ ...input, tasks: [{ ...input.tasks[0], effort: 'XL' }] }).ok, false)
  assert.equal(plan({ ...input, tasks: [{ ...input.tasks[0], authorHarness: c }] }).ok, false)
})
