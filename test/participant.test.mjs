import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { participantFacts } from '../src/participant.mjs'
import { scoreHarness } from '../src/router.mjs'
import { planMultiHarnessDispatch } from '../src/dispatch-policy.mjs'
import { planSlots } from '../src/slots.mjs'
import { checkReviewConfig, reviewersNow } from '../src/external-review.mjs'
import { evaluateLoopPolicy } from '../src/loop-policy.mjs'

const request = { participant: 'aux', provider: 'example', surface: 'cli', instance: 'desk',
  workspace: 'w', account: 'private-seat', session: 'private-turn', actor: 'private-actor',
  resource: 'revision', role: 'code', operation: 'edit', direction: 'invoke' }
function records(change = {}) {
  const req = { ...request, ...change }
  const key = { ...req, version: 1, grant: 'private-reference', pool: 'private-pool',
    plan: 'private-plan', adapterVersion: '1.0' }
  return [req, { ...key, enabled: true }, { ...key, source: 'local-check',
    verified: true, cost: 'included', observedAt: 10, expiresAt: 20 }]
}
const inspect = (...args) => participantFacts(...args, 15)
const task = { id: 'first', priority: 'P0', kind: 'code', effort: 'M' }
const plan = fleet => planMultiHarnessDispatch([task], { fleet }).assignments

test('C1 one operation on one participant and no private fields in projections', () => {
  const facts = inspect(...records())
  assert.equal(facts.next, 'consider')
  assert.equal(facts.authorized, false)
  assert.doesNotMatch(JSON.stringify(facts), /private-/)
  assert.equal(inspect(...records({ surface: 'ui', direction: 'manual' })).next, 'manual-brief')
  assert.equal(inspect(...records({ surface: 'assistant', direction: 'proposal' })).next, 'review-proposal')
  const api = records({ surface: 'api' })
  api[2].cost = 'metered'
  assert.equal(inspect(...api).next, 'check-cost')
  assert.equal(inspect(...records({ surface: 'ui' })).next, 'manual-brief')
})

test('C2 both accounts, version drift and local pauses stay isolated', () => {
  for (const field of Object.keys(records()[1]).filter(k => k !== 'enabled')) {
    for (const value of [undefined, 'other']) {
      const args = records()
      args[2][field] = value
      assert.equal(inspect(...args).roles.length, 0, field)
    }
  }
  const [req, binding, observation] = records()
  for (const patch of [{ expiresAt: 15 }, { observedAt: 16 }, { verified: false }, { source: '' }, { cost: 'unknown' }])
    assert.deepEqual(inspect(req, binding, { ...observation, ...patch }).roles, [])
  assert.equal(inspect(req, { ...binding, enabled: false }, observation).next, 'keep-disabled')
  assert.equal(inspect(req, binding, { ...observation, adapterVersion: '2' }).next, 'refresh')
  assert.equal(inspect(...records({ operation: 'inspect', role: 'review' })).next, 'consider')
  assert.equal(inspect({ ...req, account: 'another' }, binding, observation).next, 'refresh')
  assert.equal(inspect({ ...req, participant: 'another' }, binding, observation).next, 'refresh')
})

test('C3 both rankers get identical permission to consider just the verified role', () => {
  for (const enabled of [true, false]) {
    const args = records()
    args[1].enabled = enabled
    const { roles } = inspect(...args)
    for (const kind of ['code', 'review']) {
      const t = { ...task, kind }
      const expected = enabled && kind === 'code'
      const budget = { enabled: true, available: true, chunkPolicy: 'M' }
      assert.equal(Number.isFinite(scoreHarness(t, 'aux', { budget, capabilities: { aux: roles } })), expected)
      const fleet = { aux: { enabled: true, capacity: 1, roles } }
      assert.equal(planMultiHarnessDispatch([t], { fleet }).assignments.length, Number(expected))
    }
  }
})

test('C3 explicit role and promotion limits survive slots and outside review selection', () => {
  for (const name of ['claude', 'codex', 'aux']) {
    const choose = extra => planSlots({ ready: [{ ...task, effort: 'L' }], requireContracts: false,
      harnesses: { [name]: { enabled: true, capacity: 1, ...extra } } }).assignments.length
    assert.equal(choose({ roles: ['review'] }), 0)
    assert.equal(choose({ roles: ['code'], promoCredits: true }), 0)
    assert.equal(choose({ roles: ['code'], promoCredits: false }), 1)
    assert.equal(choose({ enabled: false, roles: ['code'] }), 0)
  }
})

test('C3 outside reviewers respect explicit role, capacity and promotional limits', () => {
  const review = { id: 'r', kind: 'review', authorHarness: 'author', effort: 'L' }
  const pick = (limits, override = false) => planMultiHarnessDispatch([{ ...review, allowPromoOverride: override }],
    { fleet: {}, externalReviewers: [{ id: 'openrouter', available: true, ...limits }] }).assignments.length
  for (const limits of [inspect(null, null, null), { roles: ['code'] }, { roles: null }, { enabled: false },
    { promoCredits: true }, { capacity: 0 }]) assert.equal(pick(limits), 0)
  assert.equal(pick({ promoCredits: true }, 'false'), 0)
  assert.equal(pick({ promoCredits: true }, true), 1)
  assert.equal(pick({}), 1)
})

test('C3 managed review retains effort and an explicit promotion decision', () => {
  const review = (effort, allowPromoOverride, limits = {}, roles = ['review']) => evaluateLoopPolicy({
    now: 1000, retroDue: false, harnesses: { aux: { enabled: true, capacity: 1, roles, promoCredits: true } },
    externalReviewers: [{ id: 'openrouter', available: true, ...limits }],
    pullRequests: [{ repo: 'o/r', pr: 7, commit: 'abc', authorHarness: 'author', effort, allowPromoOverride }]
  }).action === 'request_external_review'
  for (const effort of ['L', 'XL']) {
    assert.equal(review(effort, false), true)
    assert.equal(review(effort, true), false)
    assert.equal(review(effort, false, { roles: ['code'] }), false)
  }
  assert.equal(review('S', false), false)
  assert.equal(review('S', false, {}, ['code']), true)
})

test('C3 an outstanding request never revives a disabled or excluded reviewer', () => {
  const now = Date.parse('2027-01-01T10:00:00Z')
  const target = { repo: 'o/r', pr: 7, commit: 'abc' }
  const collect = limits => evaluateLoopPolicy({ now, retroDue: false, harnesses: {},
    externalReviewers: reviewersNow({ config: checkReviewConfig({ github: { enabled: true, ...limits } }), now }),
    reviewEvents: [{ ...target, type: 'external_review_requested', reviewer: 'github', at: new Date(now - 1800000).toISOString() }],
    pullRequests: [{ ...target, authorHarness: 'author' }]
  }).requests?.some(r => r.collect) ?? false
  assert.equal(collect({}), true)
  for (const limits of [{ enabled: false }, { roles: [] }, { available: false }, { capacity: 0 }])
    assert.equal(collect(limits), false)
})

test('C3 pending outside work and this batch consume the same explicit capacity', () => {
  for (const id of ['openrouter', 'github']) {
    for (const capacity of [1, 2]) {
      const result = evaluateLoopPolicy({ now: 1000, retroDue: false, harnesses: {},
        externalReviewers: [{ id, available: true, roles: ['review'], capacity }],
        activeTasks: [{ id: 'active', harness: id.toUpperCase(), startedAt: 1000 }],
        pullRequests: [7, 8].map(pr => ({ repo: 'o/r', pr, commit: 'abc', authorHarness: 'author' }))
      })
      assert.equal(result.requests?.length ?? 0, capacity - 1)
    }
  }
})

test('C3 an outstanding request takes a slot even when its PR comes last or no longer appears', () => {
  const now = Date.parse('2027-01-01T10:00:00Z')
  for (const reviewer of ['openrouter', 'github']) {
    const first = { repo: 'o/r', pr: 1, commit: 'abc', authorHarness: 'author' }
    const second = { ...first, pr: 2 }
    const event = { ...first, type: 'external_review_requested', reviewer, at: new Date(now - 60000).toISOString() }
    for (const pullRequests of [[first, second], [second, first], [second]]) {
      const ask = (capacity, reviewEvents) => evaluateLoopPolicy({ now, retroDue: false, harnesses: {}, pullRequests,
        externalReviewers: [{ id: reviewer, available: true, capacity, usedToday: 1, dailyLimit: 2 }], reviewEvents,
        activeTasks: capacity === 2 ? [{ ...first, id: 'job', harness: reviewer, startedAt: now }] : []
      }).requests?.length ?? 0
      assert.equal(ask(1, [event]), 0)
      assert.equal(ask(2, [event, event]), 1)
      assert.equal(ask(1, [event, { ...event, type: 'external_review_completed', findings: [] }]), 1)
    }
  }
})

const reviewer = { id: 'github', capacity: 1, available: true }
const outside = { fleet: {}, externalReviewers: [reviewer] }
const review = { id: 'review', kind: 'review', effort: 'L', authorHarness: 'author' }

test('C3 discard ambiguous participant IDs before filtering either roster', () => {
  const denied = { ...reviewer, enabled: false }
  const loop = evaluateLoopPolicy({ harnesses: { github: { capacity: 1, roles: ['review'] } },
    externalReviewers: [denied], readyTasks: [review] })
  assert.equal(loop.action, 'wait_capacity')
  for (const options of [{ fleet: { github: denied }, externalReviewers: [reviewer] },
    { fleet: {}, externalReviewers: [denied, reviewer] }])
    assert.deepEqual(planMultiHarnessDispatch([review], options).assignments, [])
})

test('C3 CLI counts active participants and rejects conflicting inputs', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'roster-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
  const write = (name, value) => writeFileSync(join(cwd, name), JSON.stringify(value))
  const run = (item, options, ...flags) => JSON.parse(execFileSync(process.execPath,
    [cli, 'dispatch-plan', JSON.stringify({ tasks: [item], options }), ...flags],
    { cwd, env: { HOME: cwd }, stdio: 'pipe' }))
  const fleet = { Aux: { enabled: true, capacity: 1, roles: ['code'] } }
  assert.equal(plan(fleet).length, 1)
  for (const [harness, item, options] of [['aux', task, { fleet }], ['github', review, outside]]) {
    write('active', { items: [{ id: 'active', harness, status: 'em_curso', updatedAt: Date.now() }] })
    const result = run(item, options, '--pointers', 'active')
    assert.deepEqual(result.assignments, [])
    assert.equal(result.warnings, undefined)
  }
  write('active', { items: [] })
  assert.throws(() => run(review, { ...outside, initialLoad: { github: 1 } }, '--pointers', 'active'), /one load source/i)
  const count = limits => {
    write('review.json', { github: { enabled: true, ...limits } })
    return run(review, { fleet: {} }, '--reviews', 'review.json', '--log', 'local').assignments.length
  }
  assert.equal(count({}), 1)
  assert.throws(() => run(review, outside, '--reviews', 'review.json'), /one outside roster/i)
  for (const hold of [{ roles: [] }, { capacity: 0 }, { promoCredits: true }, { available: false }]) {
    assert.equal(count(hold), 0)
    const config = checkReviewConfig({ github: { enabled: true, ...hold } })
    assert.equal(evaluateLoopPolicy({ harnesses: {}, externalReviewers: reviewersNow({ config }),
      pullRequests: [{ ...review, repo: 'o/r', pr: 1, commit: 'abc' }] }).requests, undefined)
  }
  write('local', { type: 'external_review_requested', at: new Date().toISOString(), reviewer: 'github', repo: 'o/r', pr: 1, commit: 'abc' })
  assert.equal(count({ capacity: 1 }), 0)
  assert.equal(count({ capacity: 2, dailyLimit: 2 }), 1)
})
