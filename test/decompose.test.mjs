import test from 'node:test'
import assert from 'node:assert/strict'
import { applyDecompositionToRoadmap, checkParts, planParts, validateDecomposition } from '../src/decompose.mjs'

const DOC = {
  version: 1,
  workstreams: [
    { id: 'ws-a', project: 'turnmesh', name: 'Core', order: 1 },
    { id: 'ws-b', project: 'turnmesh', name: 'UI', order: 2 }
  ],
  milestones: [
    { id: 'ms-a', workstreamId: 'ws-a', title: 'Core M1' },
    { id: 'ms-b', workstreamId: 'ws-b', title: 'UI M1' }
  ],
  stories: [
    { id: 'SEED', milestoneId: 'ms-a', workstreamId: 'ws-a', title: 'Seed', status: 'concluida' }
  ]
}

test('validateDecomposition rejects single story, duplicates, and undecomposed L stories', () => {
  assert.equal(validateDecomposition({ id: 'EP-1', title: 'Big' }, [{ id: 'A' }]).ok, false)
  const dup = validateDecomposition(
    { id: 'EP-1', title: 'Big' },
    [
      { id: 'SEED', milestoneId: 'ms-a', workstreamId: 'ws-a', title: 'Dup', effort: 'S' },
      { id: 'B', milestoneId: 'ms-a', workstreamId: 'ws-a', title: 'Still big', effort: 'L' }
    ],
    { existingIds: new Set(['SEED']) }
  )
  assert.equal(dup.ok, false)
  assert.ok(dup.errors.some((e) => e.includes('duplicate')))
  assert.ok(dup.errors.some((e) => e.includes('effort L')))
})

test('applyDecompositionToRoadmap inserts parallelizable S/M stories across workstreams and computes waves', () => {
  const res = applyDecompositionToRoadmap(
    DOC,
    { id: 'EP-SEARCH', title: 'Cross-project search', priority: 'P1', criticality: 'high' },
    [
      { id: 'SR-1', milestoneId: 'ms-a', workstreamId: 'ws-a', title: 'Index schema', effort: 'S', dependsOn: ['SEED'], assignment: { harness: 'claude' } },
      { id: 'SR-2', milestoneId: 'ms-a', workstreamId: 'ws-a', title: 'Query API', effort: 'M', dependsOn: ['SR-1'], assignment: { harness: 'antigravity' } },
      { id: 'SR-3', milestoneId: 'ms-b', workstreamId: 'ws-b', title: 'Search bar UI', effort: 'S', dependsOn: ['SR-1'], assignment: { harness: 'antigravity' } }
    ],
    { now: '2026-12-23T23:50:00.000Z' }
  )
  assert.equal(res.summary.addedCount, 3)
  assert.equal(res.summary.parallelWavesSpanned, 2) // W1: SR-1, W2: SR-2 || SR-3
  assert.deepEqual(res.summary.workstreamsTouched, ['ws-a', 'ws-b'])
  assert.ok(res.markdown.includes('**SR-2**'))
  assert.ok(res.markdown.includes('**SR-3**'))
})

const part = (id, files, dependsOn = [], extra = {}) => ({
  id, dependsOn, ...extra,
  contract: { doneCriteria: [{ id: 'C1', text: `${id} works` }], writeScope: files, size: { files: files.length, lines: 50 } }
})
const tool = (capacity, extra = {}) => ({ enabled: true, capacity, ...extra })
const PARTS = [
  part('api', ['src/api.mjs']),
  part('ui', ['src/ui.mjs']),
  part('wire', ['src/wire.mjs'], ['api']),
  part('docs', ['docs/x.md'])
]

test('checkParts says which parts can run at once', () => {
  assert.deepEqual(checkParts(PARTS), { ok: true, errors: [], waves: [['api', 'ui', 'docs'], ['wire']], sameFiles: [] })
})

test('parts writing the same files never share a wave', () => {
  const res = checkParts([part('a', ['src/']), part('b', ['src/b.mjs']), part('c', ['c.md'], ['b'])])
  assert.deepEqual(res.waves, [['a'], ['b'], ['c']])
  assert.deepEqual(res.sameFiles, [['a', 'b']])
  const apart = checkParts([part('a', ['x.mjs'], [], { project: 'one' }), part('b', ['x.mjs'], [], { project: 'two' })])
  assert.deepEqual(apart.waves, [['a', 'b']])
})

test('checkParts rejects cycles, unknown dependencies and parts without a contract', () => {
  const errors = (parts) => checkParts(parts).errors.join('; ')
  assert.match(errors([part('a', ['a'], ['b']), part('b', ['b'], ['a'])]), /cycle among parts: a, b/)
  assert.match(errors([part('a', ['a'], ['ghost'])]), /unknown part ghost/)
  assert.match(errors([part('a', ['a'], ['a'])]), /itself/)
  assert.match(errors([part('a', ['a']), part('a', ['b'])]), /duplicate/)
  assert.match(errors([{ id: 'a' }]), /must be clarified/)
  assert.match(errors([part('a', Array.from({ length: 11 }, (_, i) => `f${i}`))]), /must be split/)
  assert.equal(checkParts([part('a', ['a'], ['earlier'])], { done: ['earlier'] }).ok, true)
})

test('planParts fills free slots across tools and holds only dependent parts', () => {
  const harnesses = { claude: tool(1), grok: tool(1), antigravity: tool(1) }
  const first = planParts({ parts: PARTS, harnesses })
  assert.deepEqual(first.assignments.map((a) => a.taskId), ['api', 'ui', 'docs'])
  assert.equal(new Set(first.assignments.map((a) => a.harness)).size, 3)
  assert.deepEqual(first.waiting, [{ id: 'wire', on: ['api'] }])

  // api is done while ui and docs still run: wire starts without waiting for them.
  const active = first.assignments.filter((a) => a.taskId !== 'api').map((a) => ({ id: a.taskId, harness: a.harness }))
  const next = planParts({ parts: PARTS, done: ['api'], active, harnesses })
  assert.deepEqual(next.assignments.map((a) => a.taskId), ['wire'])
  assert.equal(next.complete, false)
  assert.equal(planParts({ parts: PARTS, done: ['api', 'ui', 'wire', 'docs'], harnesses }).complete, true)
})

test('planParts respects full, unusable and unsuitable tools', () => {
  const res = planParts({
    parts: PARTS,
    active: [{ id: 'other-work', harness: 'claude', project: 'elsewhere', contract: { writeScope: [] } }],
    harnesses: { claude: tool(1), grok: tool(2, { enabled: false }), gemini: tool(2), antigravity: tool(1) }
  })
  // gemini takes no code, so one part starts and the rest wait for a slot.
  assert.deepEqual(res.assignments.map((a) => [a.taskId, a.harness]), [['api', 'antigravity']])
  assert.deepEqual(res.held.map((h) => [h.taskId, h.action]), [['ui', 'wait'], ['docs', 'wait']])
})

test('planParts holds a part that shares files with running work', () => {
  const parts = [part('a', ['same.mjs']), part('b', ['same.mjs'])]
  const harnesses = { claude: tool(2), grok: tool(2) }
  assert.deepEqual(planParts({ parts, harnesses }).assignments.map((a) => a.taskId), ['a'])
  const res = planParts({ parts, active: [{ id: 'a', harness: 'claude' }], harnesses })
  assert.deepEqual([res.assignments, res.held[0].taskId, res.held[0].action], [[], 'b', 'wait'])
  assert.equal(planParts({ parts, active: [{ id: 'a' }], harnesses }).ok, false)
})
