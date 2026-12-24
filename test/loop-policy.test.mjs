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

const contract = (path, files = 2) => ({ doneCriteria: [{ id: 'C1', text: 'works' }], writeScope: [path], size: { files, lines: 50 } })
const policy = (over) => evaluateLoopPolicy({ lastRetroAt: RECENT_RETRO, now: NOW, ...over })
const running = (c) => [{ id: 'run', started_at: '2026-12-23T21:44:00.000Z', contract: c }]

test('contracts hold back unclear or oversized work and let the next task through', () => {
  const big = { id: 'big', contract: contract('src/a.mjs', 99) }
  const res = policy({ readyTasks: [big, { id: 'ok', contract: contract('src/b.mjs') }] })
  assert.deepEqual([res.action, res.taskId, res.held.map((h) => [h.taskId, h.action])], ['dispatch_ready', 'ok', [['big', 'split']]])
  assert.deepEqual(policy({ readyTasks: [big] }).reason, 'task_too_big')
  const bare = policy({ readyTasks: [{ id: 'bare' }], requireContracts: true })
  assert.deepEqual([bare.action, bare.reason, bare.taskId], ['prepare_task', 'contract_incomplete', 'bare'])
  assert.equal(policy({ readyTasks: [{ id: 'x', contract: null }] }).action, 'prepare_task')
  assert.equal(policy({ readyTasks: [{ id: 'bare' }] }).action, 'dispatch_ready', 'contracts stay optional')
})

test('a second task starts beside a running one only with a free slot and a separate scope', () => {
  const ready = [{ id: 'clash', contract: contract('src/run.mjs') }, { id: 'free', contract: contract('docs/') }]
  const res = policy({ activeTasks: running(contract('src/run.mjs')), readyTasks: ready, maxActive: 2 })
  assert.deepEqual([res.action, res.reason, res.taskId, res.held[0].action], ['dispatch_ready', 'parallel_scope_free', 'free', 'wait'])
  for (const over of [
    { maxActive: 1 }, {}, { maxActive: 2, readyTasks: [ready[0]] },
    { maxActive: 2, activeTasks: running(undefined) }, // unknown scope: overlap can't be ruled out
    { maxActive: 2, readyTasks: [{ id: 'bare' }] }
  ]) assert.equal(policy({ activeTasks: running(contract('src/run.mjs')), readyTasks: ready, ...over }).action, 'monitor_active', JSON.stringify(over))
})

test('only proven findings ask for a fix; unchecked or unreadable reviews ask for a check', () => {
  const finding = (id) => ({ id, claim: 'breaks', repro: { code: 'x' } })
  const ran = (failed) => ({ ran: true, failed })
  const fix = policy({ reviews: [{ taskId: 'A', findings: [finding('F1'), finding('F2')], results: { F1: ran(true) } }], activeTasks: running() })
  assert.deepEqual([fix.action, fix.reviews], ['fix_findings', [{ taskId: 'A', findings: ['F1'] }]])
  assert.equal(policy({ reviews: [{ taskId: 'A', findings: [finding('F1')] }] }).action, 'verify_findings')
  for (const bad of [null, { taskId: 'A' }, { taskId: 'A', findings: [{}] }]) assert.equal(policy({ reviews: [bad] }).action, 'verify_findings', JSON.stringify(bad))
  assert.equal(policy({ reviews: [{ taskId: 'A', findings: [finding('F1')], results: { F1: ran(false) } }, { taskId: 'B', findings: [] }] }).action, 'trigger_proactive')
})

test('parallel dispatch never repeats a running task or stops at an undeclared one', () => {
  const c = contract('src/run.mjs')
  assert.equal(policy({ maxActive: 2, activeTasks: running(c), readyTasks: [{ id: 'run', contract: c }] }).action, 'monitor_active')
  const other = { maxActive: 2, activeTasks: running(c).map((t) => ({ ...t, project: 'recoturn' })) }
  assert.equal(policy({ ...other, readyTasks: [{ id: 'next', project: 'turnmesh', contract: c }] }).taskId, 'next')
  assert.equal(policy({ ...other, readyTasks: [{ id: 'next', contract: { ...c, project: 'turnmesh' } }] }).taskId, 'next')
  assert.equal(policy({ ...other, readyTasks: [{ id: 'next', contract: c }] }).action, 'monitor_active', 'an unknown project may be the same one')
  assert.equal(policy({ maxActive: 2, activeTasks: running(c), readyTasks: [{ id: 'bare' }, { id: 'free', contract: contract('docs/') }] }).taskId, 'free')
})

test('malformed input holds work instead of crashing or being ignored', () => {
  assert.equal(evaluateLoopPolicy(null).action, 'run_retro')
  assert.equal(policy({ activeTasks: [null] }).action, 'diagnose_stale')
  assert.equal(policy({ readyTasks: [null, { id: 'ok' }] }).taskId, 'ok')
  assert.equal(policy({ reviews: { taskId: 'A' }, readyTasks: [{ id: 'ok' }] }).action, 'verify_findings')
  assert.equal(policy({ limits: { files: '10' }, readyTasks: [{ id: 'a', contract: contract('src/a.mjs') }] }).action, 'prepare_task')
})

test('retroDue decides about the retro when given; otherwise the clock does', () => {
  const old = '2026-12-23T20:00:00.000Z'
  assert.equal(policy({ lastRetroAt: old, retroDue: false }).action, 'trigger_proactive')
  assert.equal(policy({ retroDue: true }).action, 'run_retro')
  assert.equal(policy({ lastRetroAt: old, retroDue: null }).action, 'run_retro', 'unknown falls back to the clock')
})
