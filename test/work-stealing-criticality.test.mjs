import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_SCHEDULER_MODE, stepOnEvent } from '../src/scheduler.mjs'
import { applyIntakeDecision, assessRoadmapImpact, createIntakeProposal } from '../src/intake.mjs'
import { validateRoadmap } from '../src/roadmap.mjs'

test('stepOnEvent defaults to continuous_work_stealing and refills freed harness without waiting for slow task', () => {
  assert.equal(DEFAULT_SCHEDULER_MODE, 'continuous_work_stealing')
  const state = {
    tasks: [
      { id: 'slow-claude', kind: 'code', effort: 'L', status: 'em_curso', harness: 'claude' },
      { id: 'fast-ag', kind: 'code', effort: 'S', status: 'em_curso', harness: 'antigravity' },
      { id: 'next-ag', kind: 'code', effort: 'S', status: 'pronta' }
    ],
    stats: {}
  }
  const config = { harnesses: ['claude', 'antigravity'], capacity: { claude: 1, antigravity: 1 }, wip: 3 }
  const env = {
    now: Date.parse('2026-12-23T23:08:00.000Z'),
    budgets: {
      claude: { available: true, chunkPolicy: 'L', window5h: { estimatedPct: 30 } },
      antigravity: { available: true, chunkPolicy: 'L', window5h: { estimatedPct: 20 } }
    }
  }

  // Fast harness completes while slow-claude is still running
  const res = stepOnEvent(state, { type: 'task_completed', taskId: 'fast-ag' }, config, env)
  assert.equal(res.replanned, true)
  assert.deepEqual(res.stillRunning, ['slow-claude'])
  assert.equal(res.launched, 1)
  assert.equal(res.emitted[0].type, 'task_dispatched')
  assert.equal(res.emitted[0].taskId, 'next-ag')
  assert.equal(res.emitted[0].harness, 'antigravity')

  // Opt-in batch_turn waits for the slowest task barrier
  const batchRes = stepOnEvent(state, { type: 'task_completed', taskId: 'fast-ag' }, { ...config, schedulerMode: 'batch_turn' }, env)
  assert.equal(batchRes.replanned, false)
  assert.equal(batchRes.replanReason, 'batch_barrier_waiting')
  assert.equal(batchRes.launched, 0)
})

test('criticality validation and push-back ack gate protect critical deliveries', () => {
  const invalidDoc = {
    version: 1,
    workstreams: [{ id: 'ws', name: 'WS', order: 1 }],
    milestones: [{ id: 'ms', workstreamId: 'ws', title: 'MS', criticality: 'blocker-ish' }],
    stories: [{ id: 'S1', milestoneId: 'ms', workstreamId: 'ws', title: 'S1', status: 'pronta', criticality: 'critical' }]
  }
  assert.equal(validateRoadmap(invalidDoc).ok, false)

  const roadmap = [
    { id: 'crit-1', title: 'Critical launch', effort: 'M', effortDays: 1.5, priority: 'P1', criticality: 'critical', order: 0 }
  ]
  const urgent = createIntakeProposal({ id: 'jump-1', title: 'Interrupting work', effort: 'M', priority: 'P0', criticality: 'high' })
  const impact = assessRoadmapImpact(urgent, roadmap, { now: '2026-12-23T23:08:00.000Z' })
  assert.equal(impact.pushback, true)
  assert.equal(impact.requiresAck, true)
  assert.equal(impact.criticalImpacts[0].id, 'crit-1')
  assert.ok(impact.pushbackReason.includes('ack required'))

  // Without explicit ack, swap_priority pushes back and throws
  assert.throws(() => applyIntakeDecision(urgent, roadmap, 'swap_priority'), RangeError)
  // With explicit ack: true, change proceeds and propagates ETA
  const accepted = applyIntakeDecision(urgent, roadmap, 'swap_priority', { ack: true })
  assert.equal(accepted.event.type, 'intake.accepted')
})
