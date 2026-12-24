import test from 'node:test'
import assert from 'node:assert/strict'
import { computeAnalytics } from '../src/analytics.mjs'
import { evaluateEvents } from '../src/eval.mjs'
import { parseRetrosMarkdown } from '../src/rituals.mjs'
import { computeExecutionWaves, projectRoadmap } from '../src/roadmap.mjs'
import { classifyStoryArchetype, prescribeStoryPlan } from '../src/story-archetypes.mjs'

const story = (id, status, dependsOn = [], workstreamId = 'WB') => ({ id, title: id, status, dependsOn, workstreamId, milestoneId: 'M' })
const roadmap = (stories) => ({
  projects: [{ id: 'turnmesh', name: 'T' }, { id: 'other', name: 'O' }],
  workstreams: [{ id: 'WA', name: 'A', project: 'other' }, { id: 'WB', name: 'B' }],
  milestones: [{ id: 'M', title: 'M', workstreamId: 'WB' }],
  stories
})

test('what is ready is the same in every view', () => {
  const doc = roadmap([
    story('DONE', 'concluida', [], 'WA'), story('OPEN', 'em_curso', [], 'WA'), story('GONE', 'arquivada'),
    story('free', 'pronta', ['DONE']), story('waits', 'pronta', ['OPEN']), story('orphan', 'pronta', ['GONE'])
  ])
  const ready = (project) => computeExecutionWaves(doc, { project }).waves.flat().filter((n) => n.dispatchReady).map((n) => n.id)
  assert.deepEqual(ready(null), ['free'])
  assert.deepEqual(ready('turnmesh'), ['free'], 'a finished dependency in another project is finished')
  assert.equal(projectRoadmap(doc).parallelizable.length, 1)
  const { backlog, bottlenecks } = computeAnalytics({ roadmap: doc }).roadmap
  assert.deepEqual([backlog.ready, backlog.healthy], [1, false])
  assert.deepEqual(bottlenecks.map((b) => b.id), ['GONE', 'OPEN'])
})

test('rework ignores failures of archived tasks', () => {
  const log = [
    { type: 'task_added', task: { id: 'a', title: 'a' } }, { type: 'task_added', task: { id: 'b', title: 'b' } },
    { type: 'task_failed', taskId: 'b', reason: 'x' }, { type: 'task_failed', taskId: 'b', reason: 'x' }, { type: 'task_triaged', taskId: 'b', category: 'superseded', action: 'archive_superseded', toStatus: 'arquivada' }
  ].map((e, i) => ({ seq: i + 1, at: '2026-12-24T00:00:00Z', ...e }))
  assert.equal(evaluateEvents(log.slice(0, 4)).reworkRate, 1)
  const after = evaluateEvents(log)
  assert.deepEqual([after.tasksTotal, after.reworkRate], [1, 0])
})

test('a planning between retros is not read as part of one', () => {
  const [first, second] = parseRetrosMarkdown(`## Retro 001 — 2026-12-01
### What went well
- one
### Decisions
- keep

## Planning 001 — 2026-12-02
### Decisions
- not a retro decision
### Action items
- not a retro action

## Retro 002 — 2026-12-03
### What slipped
- two
`)
  assert.deepEqual([first.sections.decisions, first.actions, second.sections.slipped], [['keep'], [], ['two']])
})

test('story types follow what the title says, and doubt keeps the stricter type', () => {
  const type = (title, description) => classifyStoryArchetype({ title, description }).archetype.id
  for (const title of ['Login page crashes on submit', 'Two bugs in checkout']) {
    assert.equal(type(title), 'bug_fix', title)
    assert.equal(prescribeStoryPlan({ title }).requiresIndependentReview, true, 'a guess never removes the review')
  }
  assert.equal(prescribeStoryPlan({ title: 'Fix checkout bug' }).requiresIndependentReview, false)
  for (const title of ['Breaking change to the API', 'Incompatible config format', 'Remove API v1', 'Backwards-incompatible config format',
    'Change the default from yes to no - breaking change for clients', 'Drop the id field: not a non-breaking change', "Rename the id field: this isn't a non-breaking change", 'There is no non-breaking way to rename the id field', 'Drop the id field: this is no longer a non-breaking change', 'Cannot rename the id field with no breaking changes', 'A non-breaking rename of the id field is not possible', 'Cannot rename the id field without breaking clients']) assert.equal(type(title), 'breaking_change', title)
  assert.equal(type('Drop the id field', 'This is not\na non-breaking change'), 'breaking_change')
  assert.equal(classifyStoryArchetype({ title: 'Drop v1 endpoints', tags: ['remove', 'api'] }).archetype.id, 'breaking_change')
  assert.equal(type('Change the default answer to no', 'Breaking change for existing clients'), 'breaking_change', 'fields are read separately')
  for (const title of ['Add a non-breaking option', 'Add filters with no breaking changes', 'Not a breaking change: add a flag', "Add a flag, this isn't a breaking change",
    'Add paging with no backwards-incompatible changes', 'Add validation errors to the signup form', 'Adding validation errors to the signup form',
    'Alert on traffic spikes', 'Fixed price plans at checkout', 'Export incidents to CSV', 'Hide deprecated models from the picker', 'Let students pick two majors']) {
    assert.equal(type(title), 'new_feature', title)
    assert.equal(prescribeStoryPlan({ title }).semverBump, 'minor', title)
  }
})
