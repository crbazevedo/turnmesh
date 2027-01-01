import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { AGENT_ARCHETYPES, SPECIALIST_EXPERTS, matchTaskToAgents } from '../src/archetypes.mjs'
import { DEFAULT_HARNESS_FLEET, DEFAULT_PROJECT_WEIGHTS, orderTasksByProjectWeight } from '../src/dispatch-policy.mjs'

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')

test('C1: sample names the actual planner, matches presets and works without memory', () => {
  const sample = read('workflow.example.yaml')
  assert.match(sample, /illustrative/i)
  assert.match(sample, /src\/dispatch-policy.mjs/)
  assert.doesNotMatch(sample, /"workflow.yaml"|obsidian-contexto|atualizar-card-obsidian/)
  assert.match(sample, /knowledge_base:\s+enabled: false/)
  assert.match(sample, /turnmesh-memory/)
  for (const [name, preset] of Object.entries(DEFAULT_HARNESS_FLEET)) {
    const block = sample.split('\n  ' + name + ':\n')[1]?.split(/\n {0,2}\S/)[0]
    assert.ok(block, name)
    assert.equal(block.match(/enabled: (\w+)/)?.[1], String(preset.enabled), name)
    assert.equal(Number(block.match(/capacity: (\d+)/)?.[1]), preset.capacity, name)
  }
  const guidance = read('skills/turnmesh-decompose/SKILL.md')
  assert.match(guidance, /allowPromoOverride/)
  assert.doesNotMatch(guidance, /promo credits for .L\/review/)
})

test('C2: every suggested skill exists alongside the clone and carries a local procedure', () => {
  for (const role of [...AGENT_ARCHETYPES, ...SPECIALIST_EXPERTS]) {
    assert.ok(role.skills.length, role.id)
    for (const id of role.skills) assert.ok(read('skills/' + id + '/SKILL.md').includes('name: ' + id), id)
  }
  const match = matchTaskToAgents({ tags: ['event-sourcing', 'event-driven'] })
  assert.ok(match.skills.includes('turnmesh-rca'))
  assert.notEqual(match.catalogVersion, '1.1.0')
})

test('C3: other project names are neutral and explicit weights take precedence', () => {
  assert.deepEqual(DEFAULT_PROJECT_WEIGHTS, { turnmesh: 2 })
  assert.equal(orderTasksByProjectWeight([{ id: 1, project: 'constructor' }]).length, 1)
  const tasks = ['recoturn', 'recoturn', 'demo'].map((project, id) => ({ project, id }))
  assert.deepEqual(orderTasksByProjectWeight(tasks).map(t => t.id), [0, 2, 1])
  assert.deepEqual(orderTasksByProjectWeight(tasks, { recoturn: 2 }).map(t => t.id), [0, 1, 2])
})
