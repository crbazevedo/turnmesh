import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { refillCandidates } from '../src/refill.mjs'

const CLI = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const reviewed = (id, extra = {}) => ({
  id, title: `Story ${id}`, status: 'concluida',
  execution: { outcome: { schema: 'outcome.v1', taskId: id, at: '2026-12-24T01:00:00Z', reviewer: 'claude', independent: false, raw: { testsPassed: true, confirmedFindings: 2 }, corrected: { testsPassed: true, openFindings: 0, reReviewed: true }, ...extra } }
})
const retro = { id: 'retro-001', type: 'retro', at: '2026-12-24T01:00:00Z', actions: [{ id: 'A1', status: 'open', text: 'Do it' }, { id: 'A2', status: 'open', text: 'Planned', storyId: 'T-6' }, { id: 'A3', status: 'done', text: 'Done' }] }

test('refillCandidates repeats recorded gaps with their source, most urgent first', () => {
  const stories = [
    reviewed('T-1'),
    reviewed('T-2', { independent: true, reviewer: 'grok' }),
    reviewed('T-3', { corrected: { testsPassed: true, openFindings: 1, reReviewed: true } }),
    { id: 'T-4', title: 'Old', status: 'concluida' },
    { id: 'T-5', title: 'Stuck', status: 'bloqueada', dependsOn: ['T-1', 'T-6'] },
    { id: 'T-6', title: 'Ready', status: 'pronta' },
    reviewed('T-7', { independent: true, reviewer: 'grok', corrected: { testsPassed: true, openFindings: 2, reReviewed: true } })
  ]
  const { candidates, unknownReviews } = refillCandidates({ stories, rituals: [retro] })
  assert.deepEqual(candidates.map((c) => [c.kind, c.source]), [['open_findings', 'T-3'], ['open_findings', 'T-7'], ['blocked_story', 'T-5'], ['retro_action', 'retro-001 A1'], ['owed_review', 'T-1'], ['owed_review', 'T-3']])
  assert.deepEqual(candidates[2].waitingFor, ['T-6'])
  assert.equal(unknownReviews, 1)
  assert.throws(() => refillCandidates({}), /must be an array/)
})

test('refill says so when nothing is recorded, and refuses what it cannot read', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-refill-'))
  const run = (...args) => spawnSync(process.execPath, [CLI, 'refill', ...args], { cwd: dir, encoding: 'utf8' })
  try {
    mkdirSync(join(dir, 'rituals'))
    writeFileSync(join(dir, 'r.json'), JSON.stringify({ stories: [{ id: 'T-1', status: 'pronta' }] }))
    const empty = run('r.json', '--dir', 'rituals')
    assert.equal(empty.status, 0)
    assert.match(empty.stderr, /No recorded gap/)
    assert.deepEqual(JSON.parse(empty.stdout), { candidates: [], unknownReviews: 0 })
    for (const args of [['r.json', '--dir', 'missing'], ['missing.json'], ['--all'], ['r.json', '--dir']]) assert.equal(run(...args).status, 2, args.join(' '))
    const real = run()
    assert.equal(real.status, 0, real.stderr)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
