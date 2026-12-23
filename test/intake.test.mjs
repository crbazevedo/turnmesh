import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyIntakeDecision,
  assessRoadmapImpact,
  createIntakeProposal,
  shouldTriggerProactive
} from '../src/intake.mjs'

test('assessRoadmapImpact detects causal ETA shifts and deadline risks', () => {
  const now = Date.parse('2026-12-23T21:00:00.000Z')
  const roadmap = [
    { id: 'ms-core', title: 'Core release', priority: 'P1', effort: 'M', deadline: '2026-12-25T21:00:00.000Z' },
    { id: 'ms-docs', title: 'Docs polish', priority: 'P2', effort: 'S' }
  ]
  const urgent = createIntakeProposal({
    id: 'int-sec',
    title: 'Security hardening',
    workstream: 'platform',
    effort: 'M',
    priority: 'P0',
    source: 'user'
  })

  const impact = assessRoadmapImpact(urgent, roadmap, { capacityPerDay: 1, now })
  assert.equal(impact.requiresGate, true)
  assert.equal(impact.proposalEtaDays, 1.5)
  assert.equal(impact.shifted.length, 2)
  assert.equal(impact.shifted[0].id, 'ms-core')
  assert.equal(impact.shifted[0].deltaDays, 1.5)
  assert.equal(impact.deadlineRisks.length, 1)
  assert.equal(impact.deadlineRisks[0].id, 'ms-core')
})

test('applyIntakeDecision propagates updated ETAs on accept, split, and defer', () => {
  const roadmap = [{ id: 'ms-1', title: 'Base', priority: 'P1', effort: 'M' }]
  const prop = createIntakeProposal({ id: 'int-2', title: 'Metrics', effort: 'L', priority: 'P0' })

  const deferred = applyIntakeDecision(prop, roadmap, 'defer')
  assert.equal(deferred.event.type, 'intake.deferred')
  assert.equal(deferred.roadmap.length, 1)

  const split = applyIntakeDecision(prop, roadmap, 'split_chunk')
  assert.equal(split.event.type, 'intake.accepted')
  assert.equal(split.event.decision, 'split_chunk')
  assert.equal(split.roadmap.find((m) => m.id === 'int-2').etaDays, 0.5)
  assert.equal(split.roadmap.find((m) => m.id === 'ms-1').etaDays, 2)
})

test('shouldTriggerProactive fires only when backlog is empty, triage is clean, and no gate awaits', () => {
  assert.deepEqual(
    shouldTriggerProactive({ tasks: [{ id: 'a', status: 'concluida' }], triageIssues: 0 }),
    { trigger: true, reason: 'idle_empty_backlog' }
  )
  assert.equal(
    shouldTriggerProactive({ tasks: [{ id: 'a', status: 'pronta' }], triageIssues: 0 }).trigger,
    false
  )
  assert.equal(
    shouldTriggerProactive({ tasks: [], triageIssues: 1 }).trigger,
    false
  )
  assert.equal(
    shouldTriggerProactive({ tasks: [], triageIssues: 0 }, { pendingIntakeGates: 1 }).trigger,
    false
  )
})
