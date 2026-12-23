import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { projectRoadmap, renderBacklogMarkdown, validateRoadmap } from '../src/roadmap.mjs'

const SAMPLE = {
  version: 1,
  updatedAt: '2026-12-23T22:00:00.000Z',
  workstreams: [
    { id: 'ws-core', name: 'Core Engine', order: 1 }
  ],
  milestones: [
    { id: 'ms-1', workstreamId: 'ws-core', title: 'Feature Block 1', targetDate: '2026-12-30' }
  ],
  stories: [
    { id: 'ST-1', milestoneId: 'ms-1', workstreamId: 'ws-core', title: 'Base schema', kind: 'code', effort: 'S', priority: 'P0', status: 'concluida', assignment: { harness: 'antigravity' }, evidence: 'PR #1' },
    { id: 'ST-2', milestoneId: 'ms-1', workstreamId: 'ws-core', title: 'Review schema', kind: 'review', effort: 'S', priority: 'P1', status: 'pronta', dependsOn: ['ST-1'], assignment: { harness: 'claude' } },
    { id: 'ST-3', milestoneId: 'ms-1', workstreamId: 'ws-core', title: 'Research benchmarks', kind: 'research', effort: 'S', priority: 'P2', status: 'pronta', dependsOn: ['ST-2'], assignment: { harness: 'gemini' } },
    { id: 'ST-4', milestoneId: 'ms-1', workstreamId: 'ws-core', title: 'Active build', kind: 'code', effort: 'M', status: 'em_curso', dependsOn: ['ST-1'], assignment: { harness: 'antigravity' } },
    { id: 'ST-5', milestoneId: 'ms-1', workstreamId: 'ws-core', title: 'Archived item', kind: 'docs', effort: 'S', status: 'arquivada' }
  ]
}

test('validateRoadmap accepts valid docs and flags unknown deps', () => {
  assert.equal(validateRoadmap(SAMPLE).ok, true)
  const bad = { ...SAMPLE, stories: [...SAMPLE.stories, { id: 'ST-X', milestoneId: 'ms-1', workstreamId: 'ws-core', title: 'Bad dep', status: 'pronta', dependsOn: ['GHOST'] }] }
  const res = validateRoadmap(bad)
  assert.equal(res.ok, false)
  assert.ok(res.errors.some((e) => e.includes('GHOST')))
})

test('validateRoadmap rejects cycles, non-arrays, malformed entries, and mismatched workstreams', () => {
  assert.equal(validateRoadmap([]).ok, false)
  assert.equal(validateRoadmap({}).ok, false)
  assert.equal(validateRoadmap({ ...SAMPLE, stories: [null] }).ok, false)
  assert.equal(validateRoadmap({ ...SAMPLE, stories: [{ id: 'A', milestoneId: 'ms-1', workstreamId: 'ws-core', title: 'A', status: 'pronta', dependsOn: 'B' }] }).ok, false)

  const cycleDoc = {
    workstreams: [{ id: 'ws', name: 'WS', order: 1 }],
    milestones: [{ id: 'ms', workstreamId: 'ws', title: 'MS' }],
    stories: [
      { id: 'A', milestoneId: 'ms', workstreamId: 'ws', title: 'A', status: 'pronta', dependsOn: ['B'] },
      { id: 'B', milestoneId: 'ms', workstreamId: 'ws', title: 'B', status: 'pronta', dependsOn: ['A'] }
    ]
  }
  const cyc = validateRoadmap(cycleDoc)
  assert.equal(cyc.ok, false)
  assert.ok(cyc.errors.some((e) => e.includes('cycle')))

  const mismatchDoc = {
    workstreams: [{ id: 'ws1', name: 'WS1' }, { id: 'ws2', name: 'WS2' }],
    milestones: [{ id: 'ms1', workstreamId: 'ws1', title: 'MS1' }],
    stories: [{ id: 'S1', milestoneId: 'ms1', workstreamId: 'ws2', title: 'S1', status: 'pronta' }]
  }
  assert.equal(validateRoadmap(mismatchDoc).ok, false)
})

test('validateRoadmap rejects completed story with open dep and invalid fields', () => {
  const doc = {
    workstreams: [{ id: 'ws', name: 'WS' }],
    milestones: [{ id: 'ms', workstreamId: 'ws', title: 'MS' }],
    stories: [
      { id: 'A', milestoneId: 'ms', workstreamId: 'ws', title: 'A', status: 'pronta', effort: 'XXL', priority: 'P9' },
      { id: 'B', milestoneId: 'ms', workstreamId: 'ws', title: 'B', status: 'concluida', dependsOn: ['A'] }
    ]
  }
  const res = validateRoadmap(doc)
  assert.equal(res.ok, false)
  assert.ok(res.errors.some((e) => e.includes('effort')))
  assert.ok(res.errors.some((e) => e.includes('priority')))
  assert.ok(res.errors.some((e) => e.includes('non-completed')))
})

test('projectRoadmap excludes archived from pct, marks only pronta as parallelizable, and caps rounding at 99', () => {
  const proj = projectRoadmap(SAMPLE)
  const ms = proj.workstreams[0].milestones[0]
  assert.equal(ms.done, 1)
  assert.equal(ms.total, 4) // ST-5 archived excluded
  assert.equal(ms.pct, 25)
  assert.deepEqual(ms.parallelReady, ['ST-2']) // ST-4 em_curso excluded!
  assert.equal(proj.parallelizable.some((s) => s.id === 'ST-3'), false)
  assert.equal(proj.parallelizable.some((s) => s.id === 'ST-4'), false)
  assert.equal(proj.updatedAt, '2026-12-23T22:00:00.000Z')

  const big = {
    workstreams: [{ id: 'ws', name: 'WS' }],
    milestones: [{ id: 'ms', workstreamId: 'ws', title: 'MS' }],
    stories: Array.from({ length: 200 }, (_, i) => ({
      id: `S-${i}`, milestoneId: 'ms', workstreamId: 'ws', title: `Story ${i}`,
      status: i === 199 ? 'pronta' : 'concluida'
    }))
  }
  const bms = projectRoadmap(big).workstreams[0].milestones[0]
  assert.equal(bms.pct, 99)
  assert.equal(bms.status, 'cur')
})

test('renderBacklogMarkdown escapes titles, includes priority/evidence, and flags only ready parallel stories', () => {
  const doc = {
    ...SAMPLE,
    stories: [
      ...SAMPLE.stories.slice(0, 4),
      { id: 'ST-MD', milestoneId: 'ms-1', workstreamId: 'ws-core', title: 'Line1\n## Fake *bold*', kind: 'code', effort: 'S', status: 'backlog' }
    ]
  }
  const md = renderBacklogMarkdown(doc)
  assert.ok(md.includes('## Core Engine (20% · 1/5)'))
  assert.ok(md.includes('**ST-2** `pronta` `P1`'))
  assert.ok(md.includes('_(PR #1)_'))
  assert.ok(md.includes('**ST-2**') && md.includes('[parallel]'))
  assert.ok(!md.includes('**ST-4** `em_curso` `code` `M` @antigravity [parallel]'))
  assert.ok(!md.includes('\n## Fake'))
})

test('roadmap CLI exits non-zero on invalid doc and unknown subcommand', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-roadmap-'))
  try {
    const badFile = join(dir, 'bad.json')
    writeFileSync(badFile, JSON.stringify({ workstreams: [], milestones: [], stories: [null] }))
    const r1 = spawnSync(process.execPath, ['src/cli.mjs', 'roadmap', 'validate', badFile], { encoding: 'utf8' })
    assert.equal(r1.status, 1)
    const r2 = spawnSync(process.execPath, ['src/cli.mjs', 'roadmap', 'valdiate', badFile], { encoding: 'utf8' })
    assert.equal(r2.status, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
