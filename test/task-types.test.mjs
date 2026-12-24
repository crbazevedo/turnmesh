import test from 'node:test'
import assert from 'node:assert/strict'
import { getTaskTypeMeta, isValidTaskType, listTaskTypes, TASK_TYPES } from '../src/task-types.mjs'

test('TASK_TYPES exposes first-class bug, qa_usability, synthetic_eval, feature, research, and ops types', () => {
  for (const t of ['feature', 'bug', 'research', 'qa_usability', 'synthetic_eval', 'refactor', 'docs', 'ops', 'rca', 'retro']) {
    assert.equal(isValidTaskType(t), true)
  }
  assert.equal(isValidTaskType('mystery'), false)
  assert.equal(TASK_TYPES.bug.defaultPriority, 'P0')
  assert.equal(TASK_TYPES.qa_usability.requiresCode, false)
  assert.equal(getTaskTypeMeta('synthetic_eval').label, 'Synthetic User Eval')
  assert.ok(listTaskTypes().length >= 10)
})
