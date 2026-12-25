import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { planProactiveCascade } from '../src/workflow-loader.mjs'
import { parseYamlSubset } from '../src/yaml-subset.mjs'
import { admitTask } from '../src/contract.mjs'
import { renderBacklogMarkdown, validateRoadmap } from '../src/roadmap.mjs'

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const workflow = () => read('workflows/remote-sdlc.yaml')

test('remote SDLC has a valid DAG and all mandatory gates precede their effects', () => {
  const yaml = workflow()
  const plan = planProactiveCascade(yaml)
  assert.equal(plan.ok, true, JSON.stringify(plan))
  const nodes = new Map(parseYamlSubset(yaml).nodes.map(node => [node.id, node]))
  const needs = id => new Set([nodes.get(id)?.needs ?? []].flat())
  for (const [id, required] of [
    ['refine', ['intake']], ['spec', ['refine']], ['test_first', ['spec']],
    ['draft_pr', ['test_first']], ['admit', ['draft_pr']],
    ['implement', ['admit']], ['ci', ['implement']], ['review', ['ci']],
    ['land_gate', ['review', 'reconcile_live']], ['merge', ['land_gate']],
    ['reconcile', ['merge']], ['retro', ['reconcile']]
  ]) {
    assert.ok(nodes.has(id), id)
    for (const dep of required) assert.ok(needs(id).has(dep), id + ' needs ' + dep)
  }
})

test('the workflow planner rejects a missing prerequisite', () => {
  const invalid = 'nodes:\n  - id: merge\n    kind: deterministic\n    needs: [independent_review]\n'
  assert.equal(planProactiveCascade(invalid).ok, false)
})

test('remote protocol is discoverable and forbids unreviewed landing', () => {
  assert.match(read('AGENTS.md'), /skills\/turnmesh-remote-sdlc\/SKILL\.md/)
  const skill = read('skills/turnmesh-remote-sdlc/SKILL.md')
  assert.match(skill, /draft-only/)
  assert.match(skill, /independent review/)
  assert.match(skill, /Do not claim the lease/)
  assert.match(skill, /Do not edit pointers\.json/)
})

test('incomplete or oversized contracts cannot be admitted', () => {
  assert.notEqual(admitTask({ taskId: 'TMR-0' }).action, 'admit')
  const contract = {
    taskId: 'TMR-0',
    doneCriteria: [{ id: 'C1', text: 'one verified change' }],
    writeScope: ['src/events.mjs'],
    size: { files: 1, lines: 501 }
  }
  assert.equal(admitTask(contract).action, 'split')
})

test('the committed backlog is the exact roadmap projection and remote stories are bounded', () => {
  const doc = JSON.parse(read('roadmap.json'))
  const result = validateRoadmap(doc)
  assert.equal(result.ok, true, JSON.stringify(result.errors))
  assert.equal(read('BACKLOG.md'), renderBacklogMarkdown(doc))
  const remote = doc.stories.filter(s => /^TMR-\d+$/.test(s.id))
  assert.ok(remote.some(s => s.id === 'TMR-185'))
  for (const story of remote) {
    assert.ok(['S', 'M'].includes(story.effort), story.id)
    assert.ok(story.evidence.includes('/issues/' + story.id.slice(4)), story.id)
    const verdict = admitTask({ ...story.contract, taskId: story.id })
    assert.equal(verdict.action, 'admit', story.id + ': ' + JSON.stringify(verdict))
  }
})

test('remote review prompt is scoped, reproducible and formalized without enhancement churn', () => {
  const skill = read('skills/turnmesh-remote-sdlc/SKILL.md')
  for (const required of [
    '## Independent review prompt', 'PR URL', 'base SHA', 'head SHA',
    'BLOCKER', 'ENHANCEMENT', 'outcome.v1', 'review-triage',
    'one bounded correction round', 'REQUEST_CHANGES', 'APPROVE',
    'independent: false'
  ]) assert.ok(skill.includes(required), required)
})
