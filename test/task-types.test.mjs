import test from 'node:test'
import assert from 'node:assert/strict'
import { createMetaTask, getTaskTypeMeta, isCrossProjectTask, isValidTaskType, listTaskTypes, TASK_TYPES } from '../src/task-types.mjs'

test('TASK_TYPES exposes first-class bug, qa_usability, synthetic_eval, meta_research, feature, research, and ops types', () => {
  for (const t of ['feature', 'bug', 'research', 'qa_usability', 'synthetic_eval', 'refactor', 'docs', 'ops', 'rca', 'retro', 'meta_research']) {
    assert.equal(isValidTaskType(t), true)
  }
  assert.equal(isValidTaskType('mystery'), false)
  assert.equal(TASK_TYPES.bug.defaultPriority, 'P0')
  assert.equal(TASK_TYPES.qa_usability.requiresCode, false)
  assert.equal(TASK_TYPES.meta_research.crossProject, true)
  assert.equal(getTaskTypeMeta('synthetic_eval').label, 'Synthetic User Eval')
  assert.ok(listTaskTypes().length >= 11)
})

test('createMetaTask and isCrossProjectTask classify cross-project research meta-tasks', () => {
  const m = createMetaTask({
    id: 'META-001',
    title: 'Cross-project horizon research',
    harness: 'antigravity',
    targetProjects: ['turnmesh', 'recoturn', 'oficina']
  })
  assert.equal(m.project, 'meta')
  assert.equal(m.scope, 'cross-project')
  assert.equal(m.taskType, 'meta_research')
  assert.equal(isCrossProjectTask(m), true)
  assert.equal(isCrossProjectTask({ taskType: 'meta_research' }), true)
  assert.equal(isCrossProjectTask({ project: 'turnmesh', taskType: 'feature' }), false)
})
