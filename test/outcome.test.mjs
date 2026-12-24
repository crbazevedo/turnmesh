import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { summarizeOutcomes, validateOutcome } from '../src/outcome.mjs'
import { validateRoadmap } from '../src/roadmap.mjs'

const CLI = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const make = (taskId = 'T1', { found = 0, open = 0, reReviewed = false, ...over } = {}) => ({
  taskId,
  reviewer: 'codex',
  independent: true,
  raw: { testsPassed: true, confirmedFindings: found },
  corrected: { testsPassed: null, openFindings: open, reReviewed },
  at: '2026-12-23T10:00:00Z',
  ...over
})
// 3 of 5 tasks have findings; 5 of 6 findings fixed; 2 of those 3 re-reviewed; 4 of 5 independent.
const five = () => [
  make('T1', { found: 3, open: 1, reReviewed: true }),
  make('T2', { found: 2, reReviewed: true }),
  make('T3', { found: 1 }),
  make('T4'),
  make('T5', { independent: false })
]
const summary = { measured: true, sampleSize: 5, tasksWithFindingsPct: 60, findingsPerTask: 1.2, fixedPct: 83.3, reReviewedPct: 66.7, independentPct: 80 }
const roadmapWith = (outcomes) => ({
  workstreams: [{ id: 'ws', name: 'WS' }],
  milestones: [{ id: 'ms', workstreamId: 'ws', title: 'MS' }],
  stories: outcomes.map((outcome, i) => ({ id: `S${i}`, title: 'Story', status: 'concluida', milestoneId: 'ms', workstreamId: 'ws', execution: { outcome } }))
})

test('validateOutcome accepts unknown test results as null', () => {
  assert.deepEqual(validateOutcome(make()), { ok: true, errors: [] })
  assert.equal(validateOutcome(make('T1', { schema: 'outcome.v1', found: 2, open: 2 })).ok, true)
})

test('validateOutcome refuses missing, mistyped and impossible values', () => {
  const raw = { testsPassed: true, confirmedFindings: 1 }
  const corrected = { testsPassed: true, openFindings: 0, reReviewed: true }
  for (const over of [
    { schema: 'outcome.v2' }, { taskId: ' ' }, { reviewer: undefined }, { independent: 'yes' },
    { raw: undefined }, { raw: { ...raw, testsPassed: undefined } }, { raw: { ...raw, confirmedFindings: 1.5 } }, { raw: { ...raw, confirmedFindings: null } },
    { corrected: undefined }, { corrected: { ...corrected, openFindings: -1 } }, { corrected: { ...corrected, reReviewed: null } },
    { at: '2026-12-23' }, { at: '2026-12-23T10:00:00.000900Z' }, { at: '2026-02-30T10:00:00Z' }
  ]) assert.equal(validateOutcome({ ...make(), ...over }).ok, false, JSON.stringify(over))
  for (const bad of [null, [], 'x']) assert.equal(validateOutcome(bad).ok, false)
  assert.deepEqual(validateOutcome(make('T1', { found: 1, open: 2 })).errors, ['corrected.openFindings cannot exceed raw.confirmedFindings'])
})

test('fewer than five valid tasks is unmeasured, not zero', () => {
  const unmeasured = { measured: false, tasksWithFindingsPct: null, findingsPerTask: null, fixedPct: null, reReviewedPct: null, independentPct: null }
  assert.deepEqual(summarizeOutcomes([]), { ...unmeasured, sampleSize: 0 })
  assert.deepEqual(summarizeOutcomes(undefined), { ...unmeasured, sampleSize: 0 })
  const four = five().slice(0, 4)
  assert.deepEqual(summarizeOutcomes([...four, four[0], make('T5', { at: 'yesterday' })]), { ...unmeasured, sampleSize: 4 })
})

test('summarizeOutcomes computes each share over its own base', () => {
  assert.deepEqual(summarizeOutcomes(five()), summary)
  const clean = summarizeOutcomes(['A', 'B', 'C', 'D', 'E'].map((id) => make(id)))
  assert.equal(clean.tasksWithFindingsPct, 0)
  assert.equal(clean.fixedPct, null)
  assert.equal(clean.reReviewedPct, null)
})

test('the latest outcome per task wins, comparing instants and ignoring order', () => {
  // 11:30+02:00 is 09:30Z: later as text, earlier in time.
  const stale = make('T1', { found: 9, open: 9, at: '2026-12-23T11:30:00+02:00' })
  assert.deepEqual(summarizeOutcomes([stale, ...five()]), summary)
  assert.deepEqual(summarizeOutcomes([...five(), stale]), summary)
})

test('validateRoadmap checks execution.outcome when present', () => {
  assert.deepEqual(validateRoadmap(roadmapWith([make()])), { ok: true, errors: [] })
  assert.deepEqual(validateRoadmap(roadmapWith([make('T1', { open: 1 })])).errors, ['story S0 execution.outcome: corrected.openFindings cannot exceed raw.confirmedFindings'])
  assert.equal(validateRoadmap(roadmapWith([null])).ok, false)
})

test('CLI outcomes summarizes a roadmap and reports what it ignored', () => {
  const dir = mkdtempSync(join(tmpdir(), 'turnmesh-outcomes-'))
  try {
    const file = join(dir, 'roadmap.json')
    writeFileSync(file, JSON.stringify(roadmapWith([...five(), {}])), 'utf8')
    const run = (path) => spawnSync(process.execPath, [CLI, 'outcomes', path], { encoding: 'utf8' })
    const res = run(file)
    assert.equal(res.status, 0)
    assert.deepEqual(JSON.parse(res.stdout), summary)
    assert.match(res.stderr, /Ignored 1 invalid/)
    assert.equal(run(join(dir, 'missing.json')).status, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
