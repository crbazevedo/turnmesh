import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_HARNESS_FLEET, planMultiHarnessDispatch } from '../src/dispatch-policy.mjs'

const coders = ['antigravity', 'claude', 'codex', 'grok']
const codeTask = { id: 'first', kind: 'code', priority: 'P0', effort: 'L' }
const member = (patch = {}) => ({ enabled: true, roles: ['code', 'review', 'audit'], capacity: 1, ...patch })
const roster = names => Object.fromEntries(names.map(id => [id, member()]))
const run = (fleet, task = codeTask) => planMultiHarnessDispatch([task], { fleet }).assignments[0]

test('C1 immutable sample settings give equivalent workers equal planning capacity and scores', () => {
  for (const name of coders) {
    const entry = DEFAULT_HARNESS_FLEET[name]
    assert.equal(entry.enabled, true)
    assert.equal(entry.capacity, 2)
    assert.equal(entry.promoCredits, false)
    assert.equal(entry.model, null)
    assert.ok(Object.isFrozen(entry) && Object.isFrozen(entry.roles))
    assert.deepEqual(entry.roles, DEFAULT_HARNESS_FLEET.codex.roles)
    assert.ok(entry.roles.includes('docs'))
    assert.equal(run({ [name]: entry }).score, run(roster(['other'])).score)
  }
  const results = Array.from({ length: 24 }, (_, n) =>
    planMultiHarnessDispatch([{ ...codeTask, id: 'job-' + n }]).assignments[0].harness)
  assert.deepEqual(new Set(results), new Set(coders))
})

test('C2 explicit configuration follows the role through renaming, order and P0 load changes', () => {
  assert.equal(run(DEFAULT_HARNESS_FLEET, { ...codeTask, id: 'TMR-326' }).harness, coders[0])
  for (const name of [...coders, 'aux', 'gemini', 'muse']) {
    const peer = 'second'
    const pair = roster([name, peer])
    assert.equal(run(pair).harness, name)
    assert.equal(run(roster([peer, name])).harness, peer)
    assert.equal(run({ ...pair, [peer]: member({ headroomPct: 90 }) }).harness, peer)
    const plan = planMultiHarnessDispatch([codeTask, { id: 'later', kind: 'code' }], { fleet: pair, initialLoad: { [name]: 1 } })
    assert.deepEqual(plan.assignments.map(a => [a.taskId, a.harness]), [['first', peer]])
    for (const patch of [{ enabled: false }, { available: false }, { roles: [] }, { roles: ['review'] },
      { capacity: 0 }, { capacity: undefined }, { promoCredits: true }])
      assert.equal(run({ [name]: member(patch) }), undefined)
    for (const kind of ['review', 'audit']) {
      const review = { ...codeTask, kind, authorHarness: name }
      assert.equal(run(roster([name]), review), undefined)
      assert.equal(run(pair, review).harness, peer)
      assert.equal(run(pair, { ...review, authorHarness: peer }).harness, name)
    }
    assert.equal(run({ [name]: member({ roles: ['personal'] }) }, { ...codeTask, kind: 'personal' }).harness, name)
  }
})

test('C2 an explicit local promotion retains its budget and only a true override permits large work', () => {
  const fleet = { local: member({ promoCredits: true }) }
  for (const effort of ['L', 'XL']) {
    assert.equal(run(fleet, { ...codeTask, effort }), undefined)
    assert.equal(run(fleet, { ...codeTask, effort, allowPromoOverride: 'false' }), undefined)
    assert.equal(run(fleet, { ...codeTask, effort, allowPromoOverride: true }).harness, 'local')
  }
  const plan = planMultiHarnessDispatch([codeTask, { id: 'skip', kind: 'code' }], { fleet, assignedIds: ['skip'] })
  assert.deepEqual(plan.skipped.map(a => a.taskId), ['skip'])
  assert.equal(plan.unassigned.length, 1)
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

test('C2 managed role fallback never expands into newly illustrated work', async () => {
  const { planningEntry, planSlots } = await import('../src/slots.mjs')
  const busy = planSlots({ harnesses: { Aux: member() }, active: [{ id: 'a', harness: 'aUX' }] })
  assert.equal(busy.free, 0)
  assert.deepEqual(busy.idle, [])
  for (const [name, kind] of [['codex', 'docs'], ['gemini', 'review'], ['muse', 'code'], ['custom', 'review']]) {
    assert.equal(run({ [name]: planningEntry(name, {}, 1) }, { ...codeTask, kind }), undefined)
    assert.equal(run({ [name]: planningEntry(name, { enabled: true, roles: [kind] }, 1) }, { ...codeTask, kind }).harness, name)
  }
  const hold = { ...codeTask, kind: 'review', authorHarness: ' Codex ' }
  assert.equal(run({ codex: member() }, hold), undefined)
  const rejected = planMultiHarnessDispatch([hold], { fleet: {}, externalReviewers: [{ id: 'codex', available: true }] })
  assert.deepEqual(rejected.assignments, [])
  assert.equal(run(roster(['peer']), { ...codeTask, authorHarness: 'other' }).independentReview, false)
  const anonymous = { ...hold, authorHarness: '  ' }
  const outside = [{ id: 'peer', available: true }]
  assert.deepEqual(planMultiHarnessDispatch([anonymous], { fleet: {}, externalReviewers: outside }).assignments, [])
  assert.equal(run(roster(['peer']), anonymous).independentReview, false)
})

test('C2 mixed work stays in order, respects the supported examples and spreads matching roles', () => {
  const tasks = ['code', 'code', 'review', 'research', 'email'].map((kind, i) =>
    ({ id: String(i), kind, authorHarness: 'codex' }))
  const planned = planMultiHarnessDispatch(tasks).assignments
  assert.deepEqual(planned.map(p => p.taskId), tasks.map(t => t.id))
  assert.notEqual(planned[0].harness, planned[1].harness)
  assert.notEqual(planned[2].harness, 'codex')
  assert.equal(planned[2].independentReview, true)
  assert.deepEqual(planned.slice(3).map(p => p.harness), ['gemini', 'muse'])
})

test('C1 an unrelated conflict cannot reinstate a permanent first coding choice', () => {
  for (let i = 0; i < 16; i++) {
    const batch = [{ ...codeTask, id: 'job-' + i }]
    for (const id of ['gemini', 'muse']) {
      const externalReviewers = [{ id, enabled: false, available: false }]
      const normal = planMultiHarnessDispatch(batch).assignments
      assert.deepEqual(planMultiHarnessDispatch(batch, { externalReviewers }).assignments, normal)
      const fleet = roster(['peer', 'aux', id])
      assert.equal(planMultiHarnessDispatch(batch, { fleet, externalReviewers }).assignments[0].harness, 'peer')
    }
  }
})

test('C2 public worker names do not inherit a load from the object prototype', async () => {
  const { planSlots } = await import('../src/slots.mjs')
  const { deriveDispatchState } = await import('../src/dispatch-policy.mjs')
  for (const id of ['constructor', '__proto__', 'toString']) {
    const fleet = roster([id, 'other'])
    assert.equal(run(fleet).harness, id)
    assert.equal(planSlots({ harnesses: fleet, ready: [codeTask], requireContracts: false }).assignments[0].harness, id)
    const state = deriveDispatchState({ items: [{ id: 'a', harness: id, status: 'em_curso' }] }, { fleet })
    assert.equal(state.initialLoad[id], 1)
    assert.equal(planMultiHarnessDispatch([codeTask], { fleet, ...state }).assignments[0].harness, 'other')
  }
})

test('C2 declared roles require explicit enablement on every planning path', async () => {
  const { planSlots, usableSlots } = await import('../src/slots.mjs')
  const { evaluateLoopPolicy } = await import('../src/loop-policy.mjs')
  const task = { id: 'r', kind: 'review', authorHarness: 'writer' }
  for (const id of ['peer', 'codex']) for (const flag of [{}, { enabled: null }, { enabled: false }, { enabled: true }]) {
    const h = { capacity: 1, roles: ['review'], ...flag }, fleet = { [id]: h }
    const ok = flag.enabled === true
    assert.equal(Boolean(run(fleet, task)), ok)
    assert.equal(usableSlots(h).slots, Number(ok))
    assert.equal(planSlots({ harnesses: fleet, ready: [task], requireContracts: false }).assignments.length, Number(ok))
    const plan = evaluateLoopPolicy({ harnesses: fleet, externalReviewers: [{ id: 'github', available: true }],
      pullRequests: [{ repo: 'o/r', pr: 1, commit: 'abc', authorHarness: 'writer' }] })
    assert.equal(plan.action === 'request_external_review', !ok)
  }
})
