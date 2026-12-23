import test from 'node:test'
import assert from 'node:assert/strict'
import { nextWakeup } from '../src/scheduler.mjs'

test('nextWakeup wakes immediately when a ready task has satisfied deps', () => {
  const now = Date.parse('2026-12-23T20:00:00.000Z')
  const state = {
    tasks: [
      { id: 'dep-1', status: 'concluida' },
      { id: 'task-2', status: 'pronta', dependsOn: ['dep-1'] }
    ]
  }
  const w = nextWakeup(state, { watchdogMs: 60000 }, { now })
  assert.equal(w.reason, 'ready_task')
  assert.equal(w.delayMs, 0)
  assert.equal(w.taskId, 'task-2')
})

test('nextWakeup aligns delayMs to earliest retry backoff or cooldown', () => {
  const now = Date.parse('2026-12-23T20:00:00.000Z')
  const state = {
    tasks: [
      { id: 't1', status: 'pronta', nextRetryAt: '2026-12-23T20:00:25.000Z' }
    ]
  }
  const budgets = {
    claude: { available: false, cooldownUntil: '2026-12-23T20:00:12.000Z' }
  }
  const w = nextWakeup(state, { watchdogMs: 60000 }, { now, budgets })
  assert.equal(w.reason, 'cooldown:claude')
  assert.equal(w.delayMs, 12000)
})

test('nextWakeup clamps long waits to safety watchdog ceiling', () => {
  const now = Date.parse('2026-12-23T20:00:00.000Z')
  const state = {
    tasks: [
      { id: 't1', status: 'pronta', nextRetryAt: '2026-12-23T21:00:00.000Z' }
    ]
  }
  const w = nextWakeup(state, { watchdogMs: 60000 }, { now })
  assert.equal(w.reason, 'watchdog')
  assert.equal(w.delayMs, 60000)
})

test('nextWakeup falls back to watchdog when queue is idle', () => {
  const now = Date.parse('2026-12-23T20:00:00.000Z')
  const w = nextWakeup({ tasks: [{ id: 'done', status: 'concluida' }] }, { watchdogMs: 45000 }, { now })
  assert.equal(w.reason, 'watchdog')
  assert.equal(w.delayMs, 45000)
})
