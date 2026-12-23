import test from 'node:test'
import assert from 'node:assert/strict'
import { buildExpertPrompt, shouldEscalateToHuman } from '../src/expert.mjs'

test('shouldEscalateToHuman only escalates irreversible external categories', () => {
  assert.equal(shouldEscalateToHuman({ category: 'technical' }).escalate, false)
  assert.equal(shouldEscalateToHuman({ category: 'architecture' }).route, 'expert_agent')
  assert.equal(shouldEscalateToHuman({ category: 'public_release' }).escalate, true)
  assert.equal(shouldEscalateToHuman({ category: 'spend_money' }).escalate, true)
  assert.equal(shouldEscalateToHuman({ category: 'auth_credentials' }).escalate, true)
  assert.equal(shouldEscalateToHuman({ category: 'technical', reversible: false }).escalate, true)
})

test('buildExpertPrompt dynamically composes grounded decision prompts', () => {
  const prompt = buildExpertPrompt({
    project: 'recoturn',
    role: 'TypeScript SDK Architect',
    question: 'Should we add .d.ts now or migrate to .ts immediately?',
    contextPaths: ['room.mjs', 'package.json'],
    principles: ['Zero runtime dependencies', 'Zero build step for Node 24']
  })
  assert.ok(prompt.includes('TypeScript SDK Architect'))
  assert.ok(prompt.includes('recoturn'))
  assert.ok(prompt.includes('room.mjs'))
  assert.ok(prompt.includes('Zero runtime dependencies'))
  assert.ok(prompt.includes('Rollback / Risk'))
  assert.throws(() => buildExpertPrompt({ question: '' }), TypeError)
})
