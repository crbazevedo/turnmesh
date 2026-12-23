import test from 'node:test'
import assert from 'node:assert/strict'
import { computeExecutionWaves, validateRoadmap } from '../src/roadmap.mjs'

test('validateRoadmap accepts aguardando_externo with externalDep and rejects invalid externalDep', () => {
  const okDoc = {
    version: 1,
    workstreams: [{ id: 'ws', name: 'WS', order: 1 }],
    milestones: [{ id: 'ms', workstreamId: 'ws', title: 'MS' }],
    stories: [{
      id: 'EXT-1',
      milestoneId: 'ms',
      workstreamId: 'ws',
      title: 'Wait for GitHub CI',
      status: 'aguardando_externo',
      externalDep: { kind: 'github_ci', target: 'crbazevedo/turnmesh#38' }
    }]
  }
  assert.equal(validateRoadmap(okDoc).ok, true)
  const waves = computeExecutionWaves(okDoc)
  assert.equal(waves.parallelism.inFlight, 1)

  const badDoc = {
    ...okDoc,
    stories: [{ ...okDoc.stories[0], externalDep: { kind: '' } }]
  }
  assert.equal(validateRoadmap(badDoc).ok, false)
})
