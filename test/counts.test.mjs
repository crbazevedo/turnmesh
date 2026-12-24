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

test('story types follow what the title says', () => {
  const type = (title) => classifyStoryArchetype({ title }).archetype.id
  for (const title of ['Login page crashes on submit', 'Two bugs in checkout', 'Fixed wrong totals', 'Errors when saving']) assert.equal(type(title), 'bug_fix', title)
  for (const title of ['Breaking change to the API', 'Breaking: drop Node 18', 'Incompatible config format', 'Remove API v1', 'Change the default from yes to no - breaking change for clients', 'Removed API v1', 'Removing API v1', 'Deprecating the old endpoint']) assert.equal(type(title), 'breaking_change', title)
  assert.equal(type('Decoupling the scheduler from storage'), 'architecture_refactor')
  assert.equal(type('Add validation errors to the signup form'), 'new_feature', 'an exact word beats another form')
  for (const title of ['Alert on traffic spikes', 'Warn users approaching their quota', 'Fixed-price plans at checkout', 'Hide deprecated models from the picker']) assert.equal(type(title), 'new_feature', title)
  assert.equal(type('README: list supported platforms'), 'docs_or_research')
  assert.equal(type('Research approaches to caching'), 'docs_or_research')
  assert.equal(type('Migrate the database to Postgres'), 'architecture_refactor')
  assert.equal(type('Backwards-incompatible config format'), 'breaking_change')
  assert.equal(type('Scaling the worker pool'), 'performance_or_sre')
  for (const title of ['Add a non-breaking option', 'Add filters with no breaking changes', 'Add paging without breaking clients', 'Not a breaking change: add a flag', 'Add paging without introducing breaking changes', 'Add sorting without making any breaking changes', 'Add paging with no backwards-incompatible changes', "Add a flag, this isn't a breaking change"]) {
    assert.equal(type(title), 'new_feature', title)
    assert.equal(prescribeStoryPlan({ title }).semverBump, 'minor', title)
  }
})
