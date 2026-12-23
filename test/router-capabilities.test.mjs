import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_CAPABILITIES, selectHarness } from '../src/router.mjs'
import { evaluateLoopPolicy } from '../src/loop-policy.mjs'

const openBudget = { available: true, chunkPolicy: 'L', window5h: { estimatedPct: 10 } }

test('gemini never receives code or cli tasks, but handles research and image', () => {
  const budgets = { gemini: openBudget }
  const capacities = { gemini: 2 }
  const ctx = { budgets, stats: {}, used: {}, capacities }

  assert.equal(selectHarness({ id: 'c1', kind: 'code', effort: 'S' }, ['gemini'], ctx), null)
  assert.equal(selectHarness({ id: 'c2', kind: 'cli', effort: 'S' }, ['gemini'], ctx), null)
  assert.equal(selectHarness({ id: 'r1', kind: 'research', effort: 'S' }, ['gemini'], ctx)?.harness, 'gemini')
  assert.equal(selectHarness({ id: 'i1', kind: 'image', effort: 'S' }, ['gemini'], ctx)?.harness, 'gemini')
})

test('muse receives personal offload tasks (email, comms) and never code tasks', () => {
  const budgets = { muse: openBudget, antigravity: openBudget }
  const capacities = { muse: 2, antigravity: 2 }
  const ctx = { budgets, stats: {}, used: {}, capacities }

  assert.equal(selectHarness({ id: 'e1', kind: 'email', effort: 'S' }, ['antigravity', 'muse'], ctx)?.harness, 'muse')
  assert.equal(selectHarness({ id: 'u1', kind: 'user_notify', effort: 'S' }, ['antigravity', 'muse'], ctx)?.harness, 'muse')
  assert.equal(selectHarness({ id: 'c1', kind: 'code', effort: 'S' }, ['muse'], ctx), null)
  assert.ok(DEFAULT_CAPABILITIES.gemini.includes('eval'))
})

test('evaluateLoopPolicy accepts dispatchedAt and ISO string now', () => {
  const res = evaluateLoopPolicy({
    panelOk: true,
    activeTasks: [{ id: 'eng-1', dispatchedAt: '2026-12-23T21:47:00.000Z' }],
    now: '2026-12-23T21:48:00.000Z',
    staleTaskMs: 10 * 60 * 1000
  })
  assert.equal(res.action, 'monitor_active')
})
