import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { owedReviews, recordOutcome, summarizeOutcomes, validateOutcome } from '../src/outcome.mjs'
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

test('recordOutcome fills in bookkeeping only and leaves the rest of the story alone', () => {
  const doc = { note: 'keep', stories: [{ id: 'S0', execution: { harness: 'claude', prUrl: 'https://example.com/1' } }, { id: 'S1' }] }
  const { taskId, at, ...facts } = make('S0', { found: 2 })
  const next = recordOutcome(doc, 'S0', facts, '2026-12-24T00:00:00Z')
  assert.deepEqual(next.stories[0].execution, { harness: 'claude', prUrl: 'https://example.com/1', outcome: { schema: 'outcome.v1', at: '2026-12-24T00:00:00Z', ...facts, taskId: 'S0' } })
  assert.deepEqual([next.note, next.stories[1], doc.stories[0].execution.outcome], ['keep', { id: 'S1' }, undefined])
  for (const key of ['reviewer', 'independent', 'raw', 'corrected']) assert.throws(() => recordOutcome(doc, 'S0', { ...facts, [key]: undefined }), new RegExp(key))
  assert.throws(() => recordOutcome(doc, 'S1', make('S0')), /outcome is for S0/)
  assert.throws(() => recordOutcome(doc, 'nope', facts), /no story nope/)
})

test('CLI outcome stores a valid result and leaves the file alone otherwise', () => {
  const dir = mkdtempSync(join(tmpdir(), 'turnmesh-outcome-'))
  try {
    const file = join(dir, 'roadmap.json')
    const run = (...args) => spawnSync(process.execPath, [CLI, 'outcome', ...args], { encoding: 'utf8' })
    const doc = roadmapWith([make()])
    writeFileSync(file, JSON.stringify(doc))
    const before = readFileSync(file, 'utf8')
    const { taskId, ...facts } = make('S0', { found: 4 })
    for (const args of [[], ['S0'], ['S0', 'nope', file], ['S9', JSON.stringify(facts), file], ['S0', JSON.stringify({ ...facts, reviewer: '' }), file]]) {
      const res = run(...args)
      assert.equal(res.status, 1, args.join(' '))
      assert.match(res.stderr, /^Outcome not recorded: /)
    }
    assert.equal(readFileSync(file, 'utf8'), before)
    assert.equal(run('S0', JSON.stringify(facts), file).status, 0)
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).stories[0].execution.outcome.raw.confirmedFindings, 4)
    writeFileSync(file, JSON.stringify({ ...doc, milestones: [] }))
    assert.match(run('S0', JSON.stringify(facts), file).stderr, /roadmap is invalid/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('rituals new-retro reads the file gh-history writes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'turnmesh-retro-'))
  try {
    const file = join(dir, 'history.json')
    const pr = { repo: 'a/x', number: 7, title: 't', mergedAt: new Date(Date.now() - 1000).toISOString() }
    const draft = (data) => {
      writeFileSync(file, JSON.stringify(data))
      return spawnSync(process.execPath, [CLI, 'rituals', 'new-retro', '--dir', dir, '--prs', file], { encoding: 'utf8' })
    }
    for (const data of [[pr], { prs: [pr], runs: [] }]) assert.deepEqual(JSON.parse(draft(data).stdout).window.prs, ['x#7'])
    assert.match(draft({ runs: [] }).stderr, /no pull request list/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('owedReviews lists finished work no other vendor reviewed, oldest first', () => {
  const story = (id, outcome, status = 'concluida') => ({ id, title: id, status, ...(outcome && { execution: { outcome } }) })
  const own = (id, at) => make(id, { independent: false, reviewer: 'claude', at })
  const stories = [
    story('NEW', own('NEW', '2026-12-24T09:00:00Z')), story('OLD', own('OLD', '2026-12-24T10:00:00+02:00')), story('OK', make('OK')),
    story('NONE'), story('BAD', { taskId: 'BAD' }), story('SWAPPED', own('OTHER', '2026-12-24T00:00:00Z')), story('OPEN', own('OPEN', '2026-12-24T00:00:00Z'), 'pronta'), null
  ]
  const { owed, unrecorded } = owedReviews(stories)
  assert.deepEqual(owed.map((o) => o.taskId), ['OLD', 'NEW'])
  assert.deepEqual(unrecorded, ['NONE', 'BAD', 'SWAPPED'])
  assert.deepEqual(owedReviews(undefined), { owed: [], unrecorded: [] })
  const dir = mkdtempSync(join(tmpdir(), 'turnmesh-owed-'))
  try {
    const file = join(dir, 'roadmap.json')
    writeFileSync(file, JSON.stringify({ stories }))
    const run = (...args) => spawnSync(process.execPath, [CLI, 'outcomes', ...args], { encoding: 'utf8' })
    for (const args of [['--owed', file], [file, '--owed']]) assert.equal(JSON.parse(run(...args).stdout).owed.length, 2)
    for (const args of [['--owned'], [file, '--owned']]) assert.equal(run(...args).status, 2, args.join())
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
