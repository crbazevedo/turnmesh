import test from 'node:test'
import assert from 'node:assert/strict'
import { validateRoadmap } from '../src/roadmap.mjs'

test('validateRoadmap validates optional story execution telemetry schema', () => {
  const okDoc = {
    version: 1,
    workstreams: [{ id: 'ws', name: 'WS', order: 1 }],
    milestones: [{ id: 'ms', workstreamId: 'ws', title: 'MS' }],
    stories: [{
      id: 'TM-073',
      milestoneId: 'ms',
      workstreamId: 'ws',
      title: 'Execution telemetry',
      status: 'concluida',
      execution: {
        commitUrl: 'https://github.com/crbazevedo/turnmesh/commit/c2a4a21',
        prUrl: 'https://github.com/crbazevedo/turnmesh/pull/40',
        model: 'flash',
        reasoningEffort: 'medium',
        promptSummary: 'Add clickable story telemetry drawer',
        contextArtifacts: ['src/roadmap.mjs', 'painel/index.html'],
        outputArtifacts: ['test/execution-telemetry.test.mjs']
      }
    }]
  }
  assert.equal(validateRoadmap(okDoc).ok, true)

  const badUrl = {
    ...okDoc,
    stories: [{ ...okDoc.stories[0], execution: { commitUrl: 'javascript:alert(1)' } }]
  }
  assert.equal(validateRoadmap(badUrl).ok, false)

  const badTokens = {
    ...okDoc,
    stories: [{ ...okDoc.stories[0], execution: { tokensUsed: -5 } }]
  }
  assert.equal(validateRoadmap(badTokens).ok, false)
})
