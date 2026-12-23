import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateLoopPolicy } from '../src/loop-policy.mjs'

const NOW = Date.parse('2026-12-23T21:45:00.000Z')
const RECENT_RETRO = '2026-12-23T21:30:00.000Z'

test('evaluateLoopPolicy enforces strict deterministic priority order', () => {
  assert.equal(evaluateLoopPolicy({ panelOk: false, triageIssues: 2, now: NOW }).action, 'restart_panel')
  assert.equal(evaluateLoopPolicy({ panelOk: true, failedCi: ['turnmesh'], triageIssues: 1, now: NOW }).action, 'fix_ci')
  assert.equal(evaluateLoopPolicy({ panelOk: true, triageIssues: 1, now: NOW }).action, 'run_triage')
})

test('evaluateLoopPolicy detects stale active tasks before monitoring', () => {
  const res = evaluateLoopPolicy({
    panelOk: true,
    activeTasks: [{ id: 'stuck-1', started_at: '2026-12-23T21:20:00.000Z' }],
    lastRetroAt: RECENT_RETRO,
    now: NOW,
    staleTaskMs: 10 * 60 * 1000
  })
  assert.equal(res.action, 'diagnose_stale')
  assert.deepEqual(res.taskIds, ['stuck-1'])
})

test('evaluateLoopPolicy runs retro when due, else dispatches, waits gate, or triggers proactive', () => {
  assert.equal(
    evaluateLoopPolicy({ panelOk: true, lastRetroAt: '2026-12-23T20:00:00.000Z', now: NOW }).action,
    'run_retro'
  )
  assert.equal(
    evaluateLoopPolicy({ panelOk: true, readyTasks: [{ id: 'r1' }], lastRetroAt: RECENT_RETRO, now: NOW }).action,
    'dispatch_ready'
  )
  const gateRes = evaluateLoopPolicy({ panelOk: true, pendingGates: 1, lastRetroAt: RECENT_RETRO, now: NOW })
  assert.equal(gateRes.action, 'trigger_proactive')
  assert.equal(gateRes.pendingGates, 1)
  assert.equal(
    evaluateLoopPolicy({ panelOk: true, pendingGates: 1, allowProactive: false, lastRetroAt: RECENT_RETRO, now: NOW }).action,
    'await_gate'
  )
  assert.equal(
    evaluateLoopPolicy({ panelOk: true, lastRetroAt: RECENT_RETRO, now: NOW }).action,
    'trigger_proactive'
  )
  assert.equal(
    evaluateLoopPolicy({ panelOk: true, lastRetroAt: 'not-a-date', now: NOW }).action,
    'run_retro'
  )
  assert.equal(
    evaluateLoopPolicy({ panelOk: true, activeTasks: [{ id: 'no-ts' }], lastRetroAt: RECENT_RETRO, now: NOW }).action,
    'diagnose_stale'
  )
})
