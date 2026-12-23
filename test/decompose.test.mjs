import test from 'node:test'
import assert from 'node:assert/strict'
import { applyDecompositionToRoadmap, validateDecomposition } from '../src/decompose.mjs'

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
