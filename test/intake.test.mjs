import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyIntakeDecision,
  applyProposalToRoadmap,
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
  assert.equal(split.event.remainderId, 'int-2-rest')
  assert.equal(split.roadmap.find((m) => m.id === 'int-2').etaDays, 0.5)
  assert.equal(split.roadmap.find((m) => m.id === 'int-2-rest').effortDays, 2.5)
})

test('scheduleMilestones honors dependencies across priorities and rejects cycles/unknown deps', () => {
  const roadmap = [{ id: 'dep-p2', title: 'Foundation', priority: 'P2', effort: 'L' }]
  const prop = createIntakeProposal({ id: 'feat-p0', title: 'Feature', priority: 'P0', effort: 'L', dependsOn: ['dep-p2'] })
  const impact = assessRoadmapImpact(prop, roadmap, { capacityPerDay: 1 })
  assert.equal(impact.proposalEtaDays, 6)

  const unknown = createIntakeProposal({ id: 'bad', title: 'Bad', dependsOn: ['ghost'] })
  assert.throws(() => assessRoadmapImpact(unknown, roadmap), RangeError)

  const cyclic = [
    { id: 'a', title: 'A', priority: 'P1', effort: 'S', dependsOn: ['b'] },
    { id: 'b', title: 'B', priority: 'P1', effort: 'S', dependsOn: ['a'] }
  ]
  assert.throws(() => assessRoadmapImpact(createIntakeProposal({ id: 'c', title: 'C' }), cyclic), RangeError)
})

test('assessRoadmapImpact checks proposal own deadline and rejects duplicate ids or bad deadlines', () => {
  const now = Date.parse('2026-12-23T21:00:00.000Z')
  const overdue = createIntakeProposal({ id: 'late', title: 'Late', effort: 'L', deadline: '2026-12-24T00:00:00.000Z' })
  const impact = assessRoadmapImpact(overdue, [], { now })
  assert.equal(impact.requiresGate, true)
  assert.equal(impact.deadlineRisks[0].id, 'late')

  assert.throws(() => applyIntakeDecision(overdue, [{ id: 'late', title: 'Dup', effort: 'S' }], 'accept_reestimate'), RangeError)
  assert.throws(() => createIntakeProposal({ id: 'x', title: 'X', deadline: 'not-a-date' }), RangeError)
})

test('shouldTriggerProactive never blocks on pending gates when backlog is empty and triage is clean', () => {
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
  assert.deepEqual(
    shouldTriggerProactive({ tasks: [], triageIssues: 0 }, { pendingIntakeGates: 1 }),
    { trigger: true, reason: 'idle_with_pending_gates', pendingGates: 1 }
  )
})

test('applyProposalToRoadmap appends validated stories, handles split_chunk, and exports derived BACKLOG.md', () => {
  const doc = {
    version: 1,
    workstreams: [{ id: 'ws-core', name: 'Core', order: 1 }],
    milestones: [{ id: 'ms-1', workstreamId: 'ws-core', title: 'M1' }],
    stories: [{ id: 'S0', milestoneId: 'ms-1', workstreamId: 'ws-core', title: 'Seed', status: 'concluida' }]
  }
  const prop = createIntakeProposal({ id: 'S1', title: 'New slice', workstream: 'ws-core', effort: 'M', priority: 'P1', dependsOn: ['S0'] })
  const res = applyProposalToRoadmap(doc, prop, 'split_chunk', { harness: 'antigravity', now: '2026-12-23T23:05:00.000Z' })
  assert.deepEqual(res.event.addedIds, ['S1', 'S1-rest'])
  assert.equal(res.doc.stories.length, 3)
  assert.ok(res.markdown.includes('**S1** `pronta`'))
  assert.ok(res.markdown.includes('**S1-rest**'))
})
