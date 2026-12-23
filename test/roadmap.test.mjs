import test from 'node:test'
import assert from 'node:assert/strict'
import { projectRoadmap, renderBacklogMarkdown, validateRoadmap } from '../src/roadmap.mjs'

const SAMPLE = {
  version: 1,
  workstreams: [
    { id: 'ws-core', name: 'Core Engine', order: 1 }
  ],
  milestones: [
    { id: 'ms-1', workstreamId: 'ws-core', title: 'Feature Block 1', targetDate: '2026-12-30' }
  ],
  stories: [
    { id: 'ST-1', milestoneId: 'ms-1', workstreamId: 'ws-core', title: 'Base schema', kind: 'code', effort: 'S', status: 'concluida', assignment: { harness: 'antigravity' } },
    { id: 'ST-2', milestoneId: 'ms-1', workstreamId: 'ws-core', title: 'Review schema', kind: 'review', effort: 'S', status: 'pronta', dependsOn: ['ST-1'], assignment: { harness: 'claude' } },
    { id: 'ST-3', milestoneId: 'ms-1', workstreamId: 'ws-core', title: 'Research benchmarks', kind: 'research', effort: 'S', status: 'pronta', dependsOn: ['ST-2'], assignment: { harness: 'gemini' } }
  ]
}

test('validateRoadmap accepts valid docs and flags unknown deps', () => {
  assert.equal(validateRoadmap(SAMPLE).ok, true)
  const bad = { ...SAMPLE, stories: [...SAMPLE.stories, { id: 'ST-X', milestoneId: 'ms-1', workstreamId: 'ws-core', status: 'pronta', dependsOn: ['GHOST'] }] }
  assert.equal(validateRoadmap(bad).ok, false)
})

test('projectRoadmap computes milestone pct, parallelizable stories, and assignments', () => {
  const proj = projectRoadmap(SAMPLE)
  const ms = proj.workstreams[0].milestones[0]
  assert.equal(ms.pct, 33)
  assert.equal(ms.done, 1)
  assert.equal(ms.total, 3)
  assert.deepEqual(ms.parallelReady, ['ST-2'])
  assert.equal(proj.parallelizable.some((s) => s.id === 'ST-3'), false)
})

test('renderBacklogMarkdown exports a clean derived view', () => {
  const md = renderBacklogMarkdown(SAMPLE)
  assert.ok(md.includes('## Core Engine (33% · 1/3)'))
  assert.ok(md.includes('**ST-2**'))
  assert.ok(md.includes('@claude'))
  assert.ok(md.includes('[parallel]'))
})
