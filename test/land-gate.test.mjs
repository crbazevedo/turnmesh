import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { changedSince, landGate, titleStories } from '../src/land-gate.mjs'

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

test('each update from the base is judged on its own', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-since-'))
  const raw = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' })
  const git = (...a) => { const r = raw(...a); assert.equal(r.status, 0, r.stderr || r.stdout); return r.stdout.trim() }
  const write = (file, text) => writeFileSync(join(dir, file), text)
  const commit = (m) => { git('add', '-A'); git('commit', '-q', '-m', m); return git('rev-parse', 'HEAD') }
  const onMain = (file, text) => { git('checkout', '-q', 'main'); write(file, text); commit('main'); git('checkout', '-q', 'work') }
  const since = (sha) => changedSince(sha, 'main', dir)
  try {
    git('init', '-q', '-b', 'main'); write('a', 'one\n'); write('gone', 'x\ny\nz\n'); commit('base')
    git('checkout', '-q', '-b', 'work'); write('a', 'shared\n'); rmSync(join(dir, 'gone')); write('own', '1\n')
    const reviewed = commit('work')
    // The base makes the same edit, then improves it: both updates are clean.
    for (const text of ['shared\n', 'shared, improved\n']) { onMain('a', text); git('merge', '-q', '--no-edit', 'main') }
    assert.deepEqual(since(reviewed), [])
    // Deleted here, edited there: git leaves no conflict markers, but someone had to choose.
    onMain('gone', 'x\ny\nz\nw\n')
    assert.equal(raw('merge', '-q', '--no-edit', 'main').status, 1)
    write('gone', 'x\ny\nz\nw\n'); const kept = commit('keep theirs')
    assert.deepEqual(since(reviewed), ['gone'])
    write('own', '2\n'); commit('late'); write('own', '1\n'); commit('undo')
    assert.deepEqual(since(kept), ['own'], 'undone work still counts')
    // Work merged in from another branch was not part of the review.
    git('checkout', '-q', '-b', 'side', kept); write('side', 's\n'); const side = commit('side'); git('checkout', '-q', 'work'); git('merge', '-q', '--no-edit', 'side')
    assert.deepEqual(since(kept).sort(), ['own', 'side'])
    assert.equal(since(side), null, 'a commit from a merged side branch is not the reviewed line')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('titleStories reads only the closing group and refuses what it cannot read', () => {
  const known = ['TM-1', 'RCT-2']
  assert.deepEqual(titleStories('feat(x): y (TM-1)', known), ['TM-1'])
  assert.deepEqual(titleStories('feat: y (TM-1, RCT-2 & TM-1) ', known), ['TM-1', 'RCT-2'])
  for (const title of ['chore: close TM-1', 'fix (UTF-8): x', 'docs: y (v0.8.0)', 'fix: names (UTF-8)', 'x (see notes)', '', undefined]) assert.deepEqual(titleStories(title, known), [], String(title))
  for (const title of ['x (TM-1..3)', 'x (TM-1 and more)', 'x (part of TM-1)']) assert.throws(() => titleStories(title, known), /cannot read/, title)
})

test('land-gate-pr applies the same check to the story in the title', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-gate-pr-'))
  const git = (...a) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim() }
  const save = (outcomeCommit) => {
    writeFileSync(join(dir, 'roadmap.json'), JSON.stringify({ stories: [{ id: 'TM-1', contract, ...(outcomeCommit && { execution: { outcome: { ...outcome(), taskId: 'TM-1', commit: outcomeCommit } } }) }] }))
    git('add', '.'); git('commit', '-q', '-m', 'save'); return git('rev-parse', 'HEAD')
  }
  const pr = (title = 'feat: x (TM-1)') => spawnSync(process.execPath, [CLI, 'land-gate-pr', title, 'main'], { cwd: dir, encoding: 'utf8' })
  try {
    git('init', '-q', '-b', 'main'); save(); git('checkout', '-q', '-b', 'work')
    mkdirSync(join(dir, 'src')); writeFileSync(join(dir, 'src/a.mjs'), 'one\n'); git('add', '.'); git('commit', '-q', '-m', 'work')
    assert.equal(pr().status, 1)
    assert.match(pr().stdout, /no review outcome/)
    save(git('rev-parse', 'HEAD'))
    assert.deepEqual([pr().status, JSON.parse(pr().stdout)[0].ok], [0, true])
    for (const title of ['chore: tidy up', 'fix: names (UTF-8)', '$(exit 9)']) assert.match(pr(title).stdout, /^Skipped: /, title)
    assert.equal(pr('feat: x (TM-9)').status, 2, 'a story nobody planned')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('--repo checks another repository against the story in this roadmap', () => {
  const root = mkdtempSync(join(tmpdir(), 'tm-gate-repo-'))
  const [home, other] = ['home', 'other'].map((name) => { mkdirSync(join(root, name)); return join(root, name) })
  const git = (...a) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t', '-c', 'commit.gpgsign=false', ...a], { cwd: other, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim() }
  const write = (file, text) => { writeFileSync(join(other, file), text); git('add', '.'); git('commit', '-q', '-m', file); return git('rev-parse', 'HEAD') }
  const run = (cmd, ...args) => { const r = spawnSync(process.execPath, [CLI, cmd, ...args], { cwd: home, encoding: 'utf8' }); return { status: r.status, out: r.stdout, err: r.stderr } }
  try {
    git('init', '-q', '-b', 'main'); write('README.md', 'x'); git('checkout', '-q', '-b', 'work')
    mkdirSync(join(other, 'src'))
    const commit = write('src/a.mjs', 'one\n')
    writeFileSync(join(home, 'roadmap.json'), JSON.stringify({ stories: [{ id: 'TM-1', contract, execution: { outcome: { ...outcome(), taskId: 'TM-1', commit } } }] }))
    assert.equal(run('land-gate', 'TM-1', 'main', '--repo', other).status, 0)
    assert.equal(run('landing-check', '--repo', other, 'TM-1', 'main').status, 0)
    assert.equal(run('land-gate', 'TM-1', 'main').status, 2, 'home is not a git repository')
    assert.match(run('land-gate', 'TM-1', 'main', '--repo').err, /--repo needs/)
    write('CHANGELOG.md', 'late')
    const late = run('land-gate', 'TM-1', 'main', '--repo', other)
    assert.equal(late.status, 1)
    assert.match(late.out, /files outside the contract: CHANGELOG.md/)
    assert.match(late.out, /changed after the review: CHANGELOG.md/)
    assert.equal(run('landing-check', 'TM-1', 'main', '--repo', other).status, 1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
