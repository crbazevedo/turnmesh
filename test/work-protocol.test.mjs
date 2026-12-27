// Characterization and documentation tests. No production profile resolver is assumed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { prescribeStoryPlan } from '../src/story-archetypes.mjs'
import { admitTask } from '../src/contract.mjs'
import { validateOutcome } from '../src/outcome.mjs'
import { projectRoadmap, renderBacklogMarkdown, validateRoadmap } from '../src/roadmap.mjs'
import { parseYamlSubset } from '../src/yaml-subset.mjs'

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const profiles = ['Explore', 'Deliver', 'Spec-first']

test('one protocol is discoverable and all three treatments are examples', () => {
  assert.ok(read('AGENTS.md').includes('docs/architecture.md#managed-work-protocol-v1'))
  const sections = read('docs/architecture.md').split(/^## Managed work protocol v1$/m)
  assert.equal(sections.length, 2)
  const section = sections[1].split(/^## /m)[0]
  assert.match(section, /design target/i)
  for (const name of profiles) assert.ok(section.includes('| ' + name + ' |'))
})

test('an adjustable plan and the mandatory remote review are distinct inputs', () => {
  const suggested = prescribeStoryPlan({ archetype: 'breaking_change' }, {
    tests: [], requiresIndependentReview: false
  })
  assert.equal(suggested.archetypeId, 'breaking_change')
  assert.deepEqual(suggested.tests, [])
  assert.equal(suggested.requiresIndependentReview, false)
  const dag = parseYamlSubset(read('workflows/remote-sdlc.yaml'))
  assert.equal(dag.nodes.find(n => n.id === 'review')?.gate, 'independent_review')
  assert.equal(dag.nodes.find(n => n.id === 'merge')?.gate, 'human_approval')
})

test('three different treatments use one admission contract across stages', () => {
  const examples = [
    ['Explore', ['experiments/'], 40],
    ['Deliver', ['src/one.mjs', 'test/one.test.mjs'], 80],
    ['Spec-first', ['docs/specs/example.md', 'test/one.test.mjs', 'src/one.mjs'], 120]
  ]
  assert.deepEqual(examples.map(([name]) => name), profiles)
  const contracts = examples.map(([name, writeScope, lines]) => ({
    taskId: name, project: 'example', writeScope, size: { files: writeScope.length, lines },
    doneCriteria: [{ id: 'C1', text: 'Verify the ' + name + ' artifact' }]
  }))
  for (const contract of contracts) {
    assert.equal(admitTask(contract).action, 'admit')
    assert.equal(admitTask({ ...contract, doneCriteria: [] }).action, 'clarify')
    assert.equal(admitTask({ ...contract, size: { files: 1, lines: 501 } }).action, 'split')
  }
  const [explore, deliver, spec] = contracts
  assert.equal(admitTask(deliver, { active: [explore] }).action, 'admit')
  assert.equal(admitTask(spec, { active: [deliver] }).action, 'wait')
})

test('a valid independent technical outcome can exist without a GitHub review', () => {
  const evidence = { schema: 'outcome.v1', taskId: 'example-1', reviewer: 'fixture', independent: true,
    at: '2026-12-27T00:00:00Z', commit: 'a'.repeat(40),
    raw: { testsPassed: true, confirmedFindings: 0 },
    corrected: { testsPassed: true, openFindings: 0, reReviewed: false } }
  assert.equal(validateOutcome(evidence).ok, true)
  assert.equal(validateOutcome({ ...evidence, independent: 'approved' }).ok, false)
})

test('the planning issue maps to one bounded story and a derived backlog', () => {
  const doc = JSON.parse(read('roadmap.json'))
  const source = 'https://github.com/crbazevedo/turnmesh/issues/238'
  const matches = doc.stories.filter(s => s.evidence === source)
  assert.deepEqual(matches.map(s => s.id), ['TMR-238'])
  const [story] = matches
  assert.equal(admitTask({ ...story.contract, taskId: story.id }).action, 'admit')
  assert.equal(validateRoadmap(doc).ok, true)
  assert.equal(renderBacklogMarkdown(doc), read('BACKLOG.md'))
  if (story.refinement?.pending) {
    assert.ok(['backlog', 'bloqueada'].includes(story.status))
    assert.ok(!projectRoadmap(doc).parallelizable.some(s => s.id === story.id))
  }
})
