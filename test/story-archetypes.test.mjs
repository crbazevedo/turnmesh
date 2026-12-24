import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyStoryArchetype, prescribeStoryPlan, STORY_ARCHETYPES } from '../src/story-archetypes.mjs'

test('classifyStoryArchetype identifies architecture refactors, bugs, breaking changes, and docs', () => {
  assert.equal(classifyStoryArchetype({ title: 'Layered architecture refactor for outer-loops control-plane' }).archetype.id, 'architecture_refactor')
  assert.equal(classifyStoryArchetype({ title: 'Fix regression crash on startup' }).archetype.id, 'bug_fix')
  assert.equal(classifyStoryArchetype({ title: 'Breaking incompatible v2 API removal' }).archetype.id, 'breaking_change')
  assert.equal(classifyStoryArchetype({ title: 'Research spike and docs tutorial' }).archetype.id, 'docs_or_research')
  assert.equal(Object.keys(STORY_ARCHETYPES).length, 6)
})

test('prescribeStoryPlan returns adjustable starting playbook and honors overrides', () => {
  const def = prescribeStoryPlan({ id: 'TM-X', title: 'Decouple FSM via layered refactor' })
  assert.equal(def.archetypeId, 'architecture_refactor')
  assert.equal(def.semverBump, 'minor')
  assert.equal(def.requiresIndependentReview, true)
  assert.ok(def.tests.includes('parity'))
  assert.ok(def.experts.includes('expert_ddd_modeling'))
  assert.equal(def.customized, false)

  const custom = prescribeStoryPlan(
    { id: 'TM-X', title: 'Decouple FSM via layered refactor' },
    { semverBump: 'major', experts: ['expert_security'] }
  )
  assert.equal(custom.semverBump, 'major')
  assert.deepEqual(custom.experts, ['expert_security'])
  assert.equal(custom.customized, true)
})

test('classifyStoryArchetype & prescribeStoryPlan apply Claude/Grok fixes (snake_case, breaking precedence, null overrides, patch internal refactor)', () => {
  assert.equal(classifyStoryArchetype({ taskType: 'breaking_change' }).archetype.id, 'breaking_change')
  assert.equal(classifyStoryArchetype({ title: 'Breaking: add new settings dashboard' }).archetype.id, 'breaking_change')
  assert.equal(prescribeStoryPlan({ title: 'Internal refactor', publicContract: false }).semverBump, 'patch')
  const nullOv = prescribeStoryPlan({ title: 'New feature' }, null)
  assert.equal(nullOv.customized, false)
  const badOv = prescribeStoryPlan({ title: 'New feature' }, { tests: 'not-an-array' })
  assert.equal(badOv.customized, false)
})
