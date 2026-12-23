import test from 'node:test'
import assert from 'node:assert/strict'
import { computeExecutionWaves } from '../src/roadmap.mjs'

test('computeExecutionWaves separates conceptual, topological, and dispatch parallelism', () => {
  const doc = {
    version: 1,
    workstreams: [
      { id: 'ws-a', project: 'turnmesh', name: 'A', order: 1 },
      { id: 'ws-b', project: 'turnmesh', name: 'B', order: 2 }
    ],
    milestones: [
      { id: 'ms-a', workstreamId: 'ws-a', title: 'MA' },
      { id: 'ms-b', workstreamId: 'ws-b', title: 'MB' }
    ],
    stories: [
      { id: 'S1', milestoneId: 'ms-a', workstreamId: 'ws-a', title: 'Root A', status: 'concluida' },
      { id: 'S2', milestoneId: 'ms-a', workstreamId: 'ws-a', title: 'Branch A1', status: 'pronta', dependsOn: ['S1'] },
      { id: 'S3', milestoneId: 'ms-a', workstreamId: 'ws-a', title: 'Branch A2', status: 'em_curso', dependsOn: ['S1'] },
      { id: 'S4', milestoneId: 'ms-b', workstreamId: 'ws-b', title: 'Join B', status: 'pronta', dependsOn: ['S2', 'S3'] }
    ]
  }
  const res = computeExecutionWaves(doc, { project: 'turnmesh' })
  assert.equal(res.parallelism.conceptualStreams, 2)
  assert.equal(res.parallelism.topologicalMaxWidth, 2) // S2 & S3 in wave 1!
  assert.equal(res.parallelism.totalWaves, 3) // W0, W1, W2
  assert.equal(res.parallelism.dispatchReady, 1) // only S2 (S4 blocked by S2/S3)
  assert.equal(res.parallelism.inFlight, 1) // S3
  assert.equal(res.edges.some((e) => e.from === 'S2' && e.to === 'S4' && e.crossWorkstream === true), true)
})
