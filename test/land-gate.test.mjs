import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { landGate } from '../src/land-gate.mjs'

const CLI = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const contract = { doneCriteria: [{ id: 'C1', text: 'works' }], writeScope: ['src/a.mjs'], size: { files: 1, lines: 10 } }
const outcome = (found = 0, over = {}) => ({ taskId: 'T1', reviewer: 'grok', independent: true, raw: { testsPassed: true, confirmedFindings: found }, corrected: { testsPassed: true, openFindings: 0, reReviewed: found > 0, ...over }, at: '2026-12-24T00:00:00Z' })
const gate = (over = {}) => landGate({ taskId: 'T1', contract, outcome: outcome(), changes: [{ file: 'src/a.mjs', lines: 5 }], changedSinceReview: ['roadmap.json', 'rituals/x.json'], ...over })

test('a story with complete evidence may merge', () => {
  assert.deepEqual([gate().ok, gate().reasons], [true, []])
  assert.equal(gate({ outcome: outcome(3) }).ok, true)
})

test('each gap in the evidence is its own reason to refuse', () => {
  for (const [over, reason] of [
    [{ contract: undefined }, /no contract/], [{ contract: {} }, /invalid contract/],
    [{ changes: [{ file: 'src/b.mjs', lines: 1 }] }, /outside the contract: src\/b/], [{ changes: [{ file: 'src/a.mjs', lines: 11 }] }, /lines: 11, contract allows 10/], [{ changes: [{ file: 'roadmap.json', lines: 1 }] }, /changes nothing/],
    [{ outcome: undefined }, /no review outcome/], [{ outcome: {} }, /outcome is invalid/], [{ outcome: { ...outcome(), taskId: 'T2' } }, /is for T2/],
    [{ outcome: outcome(0, { testsPassed: null }) }, /test result is unknown/], [{ outcome: outcome(0, { testsPassed: false }) }, /tests failed/],
    [{ outcome: outcome(2, { openFindings: 1 }) }, /1 review finding\(s\) still open/], [{ outcome: outcome(2, { reReviewed: false }) }, /not reviewed again/],
    [{ changedSinceReview: null }, /reviewed commit is missing/], [{ changedSinceReview: ['src/a.mjs'] }, /changed after the review: src\/a/]
  ]) {
    const res = gate(over)
    assert.equal(res.ok, false, String(reason))
    assert.match(res.reasons.join('\n'), reason)
  }
})

test('land-gate ties the review to the exact commit on the branch', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-gate-'))
  const git = (...a) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim() }
  const commit = (m) => { git('add', '.'); git('commit', '-q', '-m', m); return git('rev-parse', 'HEAD') }
  const run = () => spawnSync(process.execPath, [CLI, 'land-gate', 'T1', 'main'], { cwd: dir, encoding: 'utf8' })
  const record = (sha) => { writeFileSync(join(dir, 'roadmap.json'), JSON.stringify({ stories: [{ id: 'T1', contract, execution: { outcome: { ...outcome(), commit: sha } } }] })); commit('record') }
  try {
    const lines = (over) => Array.from({ length: 20 }, (_, i) => over[i] ?? `line ${i}`).join('\n') + '\n'
    const fromMain = (over) => { git('checkout', '-q', 'main'); writeFileSync(join(dir, 'src/a.mjs'), lines(over)); commit('someone else'); git('checkout', '-q', 'work') }
    git('init', '-q', '-b', 'main'); writeFileSync(join(dir, 'roadmap.json'), '{"stories":[]}')
    mkdirSync(join(dir, 'src')); writeFileSync(join(dir, 'src/a.mjs'), lines({}))
    const base = commit('base'); git('checkout', '-q', '-b', 'work')
    assert.equal(run().status, 2, 'unknown story')
    writeFileSync(join(dir, 'src/a.mjs'), lines({ 0: 'mine' }))
    const reviewed = commit('work')
    record(reviewed)
    assert.deepEqual([run().status, JSON.parse(run().stdout).reasons], [0, []])
    for (const sha of [undefined, base, 'f'.repeat(40), '--all']) { record(sha); assert.match(run().stdout, /reviewed commit is missing/, String(sha)) }
    record(reviewed)
    fromMain({ 19: 'theirs' }); git('merge', '-q', '--no-edit', 'main')
    assert.equal(run().status, 0, 'a clean update from main keeps the review, even in the same file')
    const updated = git('rev-parse', 'HEAD')
    fromMain({ 0: 'clash', 19: 'theirs' })
    spawnSync('git', ['merge', '-q', 'main'], { cwd: dir }); writeFileSync(join(dir, 'src/a.mjs'), lines({ 0: 'resolved', 19: 'theirs' })); commit('resolve')
    assert.match(run().stdout, /changed after the review: src\/a.mjs/, 'a resolved conflict is new code')
    git('reset', '-q', '--hard', updated)
    writeFileSync(join(dir, 'src/a.mjs'), lines({ 0: 'late', 19: 'theirs' })); commit('late fix')
    assert.equal(run().status, 1)
    assert.match(run().stdout, /changed after the review: src\/a.mjs/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
