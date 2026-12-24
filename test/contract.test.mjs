import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { admitTask, checkLanding, outOfScope, parseNumstat, scopesOverlap } from '../src/contract.mjs'

const CLI = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const make = (over = {}) => ({ taskId: 'T1', doneCriteria: [{ id: 'C1', text: 'tests pass' }], writeScope: ['src/a.mjs', 'docs/'], size: { files: 2, lines: 80 }, ...over })

test('a complete, small, non-overlapping task is admitted', () => {
  assert.deepEqual(admitTask(make()), { action: 'admit', reasons: [] })
  assert.equal(admitTask(make({ writeScope: [], size: { files: 0, lines: 0 } })).action, 'admit')
})

test('anything undeclared is clarified, never assumed small', () => {
  for (const over of [{ taskId: '' }, { doneCriteria: [] }, { doneCriteria: new Array(1) }, { writeScope: new Array(1) }, { doneCriteria: [{ id: 'C1' }] }, { doneCriteria: [{ id: 'C', text: 'a' }, { id: 'C', text: 'b' }] }, { writeScope: undefined }, { size: undefined }, { size: { files: 1 } }, { size: { files: '1', lines: 5 } }, { size: { files: -1, lines: 5 } }]) {
    assert.equal(admitTask(make(over)).action, 'clarify', JSON.stringify(over))
  }
  assert.equal(admitTask(null).action, 'clarify')
})

test('scope entries that escape the repository or hide their reach are refused', () => {
  for (const entry of ['/etc/x', '../x', 'src/../../x', './src', 'src//a', 'src/*.mjs', '', ' src/a', 'src\\a', '/', 'src/a\u0000.mjs', 'C:/x/a.mjs']) {
    assert.equal(admitTask(make({ writeScope: [entry] })).action, 'clarify', entry)
  }
})

test('declared size over a limit asks for a split; the limit itself is allowed', () => {
  assert.equal(admitTask(make({ size: { files: 3, lines: 10 } }), { limits: { files: 3 } }).action, 'admit')
  assert.deepEqual(admitTask(make({ size: { files: 4, lines: 10 } }), { limits: { files: 3 } }), { action: 'split', reasons: ['files: declared 4, limit 3'] })
  assert.throws(() => admitTask(make(), { limits: { files: null } }), /limits.files/)
})

test('only work in the same project can overlap', () => {
  const at = (project, other, writeScope = ['src/a.mjs']) => admitTask(make({ project }), { active: [{ taskId: 'T2', project: other, writeScope }] }).action
  assert.equal(at('turnmesh', 'recoturn'), 'admit')
  assert.equal(at('turnmesh', 'recoturn', null), 'admit')
  for (const [a, b] of [['turnmesh', 'turnmesh'], ['turnmesh', ' TurnMesh'], ['turnmesh', undefined], [undefined, 'recoturn'], ['', 'recoturn'], [undefined, undefined]]) assert.equal(at(a, b), 'wait', `${a} and ${b}`)
})

test('overlap with active work waits, including unreadable active scopes', () => {
  const active = (writeScope, taskId = 'T2') => ({ active: [{ taskId, writeScope }] })
  assert.equal(admitTask(make(), active(['docs/guide.md'])).action, 'wait')
  assert.equal(admitTask(make(), active(['SRC/A.mjs'])).action, 'wait')
  assert.equal(admitTask(make(), active(undefined)).action, 'wait')
  assert.equal(admitTask(make(), active(['src/ab.mjs', 'docs2/'])).action, 'admit')
  assert.equal(admitTask(make(), active(['docs/'], 'T1')).action, 'admit')
  assert.equal(admitTask(make(), active(new Array(1))).action, 'wait')
  assert.equal(admitTask(make(), { active: new Array(1) }).action, 'wait')
  assert.equal(scopesOverlap(['src/caf\u00e9.mjs'], ['src/cafe\u0301.mjs']), true)
  assert.equal(scopesOverlap(['src'], ['src/a.mjs']), true)
})

test('outOfScope reports every undeclared path', () => {
  assert.deepEqual(outOfScope(make(), ['src/a.mjs', 'docs/x/y.md', 'src/b.mjs', 'docs2/x', 'docs/../src/b.mjs']), ['src/b.mjs', 'docs2/x', 'docs/../src/b.mjs'])
  assert.deepEqual(outOfScope(make(), ['docs/[id].js']), [])
  assert.throws(() => outOfScope({}, []), /invalid contract/)
})

test('CLI exit codes separate allowed, refused and unreadable', () => {
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' }).status
  const c = JSON.stringify(make())
  assert.equal(run('admit', c), 0)
  assert.equal(run('admit', '{}'), 1)
  assert.equal(run('admit', 'nope'), 2)
  assert.equal(run('scope-check', c, 'docs/a.md'), 0)
  assert.equal(run('scope-check', c, 'other.md'), 1)
})

test('checkLanding compares real files and lines with the declaration', () => {
  const at = (file, lines = 10) => ({ file, lines })
  assert.equal(checkLanding(make(), [at('src/a.mjs', 80), at('roadmap.json', 900), at('rituals/planning-1.json')]).ok, true)
  const over = checkLanding(make(), [at('src/a.mjs', 60), at('docs/a.md', 21), at('other.mjs', null)])
  assert.deepEqual([over.ok, over.outOfScope, over.oversize, over.actual, over.unmeasured], [false, ['other.mjs'], ['files', 'lines'], { files: 3, lines: 81 }, ['other.mjs']])
  assert.deepEqual(parseNumstat('3\t1\tsrc/a b.mjs\0-\t-\tx.png\0'), [at('src/a b.mjs', 4), at('x.png', null)])
  assert.throws(() => parseNumstat('nonsense'), /unreadable/)
})

test('landing-check reads the branch itself and refuses uncommitted work', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-landing-'))
  const git = (...a) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir }).status, 0, a.join(' '))
  const run = (...a) => spawnSync(process.execPath, [CLI, 'landing-check', ...a], { cwd: dir, encoding: 'utf8' })
  try {
    const { taskId, ...contract } = make()
    writeFileSync(join(dir, 'roadmap.json'), JSON.stringify({ stories: [{ id: 'T1', contract }, { id: 'T2' }] }))
    git('init', '-q', '-b', 'main'); git('add', '.'); git('commit', '-q', '-m', 'base'); git('checkout', '-q', '-b', 'work')
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, 'src/a.mjs'), 'one\ntwo\n')
    assert.equal(run('T1', 'main').status, 2, 'uncommitted')
    git('add', '.'); git('commit', '-q', '-m', 'work')
    const ok = run('T1', 'main')
    assert.deepEqual([ok.status, JSON.parse(ok.stdout).actual], [0, { files: 1, lines: 2 }])
    writeFileSync(join(dir, 'extra.mjs'), 'x\n'); git('add', '.'); git('commit', '-q', '-m', 'extra')
    const bad = run(JSON.stringify(make()), 'main')
    assert.deepEqual([bad.status, JSON.parse(bad.stdout).outOfScope], [1, ['extra.mjs']])
    // Local git settings must not hide changes from the comparison.
    git('config', 'status.showUntrackedFiles', 'no')
    writeFileSync(join(dir, 'left.mjs'), 'x')
    assert.equal(run('T1', 'main').status, 2, 'untracked')
    rmSync(join(dir, 'left.mjs'))
    git('update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},vendor/lib`); git('commit', '-q', '-m', 'submodule')
    git('config', 'diff.ignoreSubmodules', 'all')
    mkdirSync(join(dir, 'vendor/lib'), { recursive: true })
    assert.deepEqual(JSON.parse(run('T1', 'main').stdout).outOfScope, ['extra.mjs', 'vendor/lib'])
    git('config', 'diff.relative', 'true')
    const sub = spawnSync(process.execPath, [CLI, 'landing-check', JSON.stringify(make()), 'main'], { cwd: join(dir, 'src'), encoding: 'utf8' })
    assert.deepEqual(JSON.parse(sub.stdout).outOfScope, ['extra.mjs', 'vendor/lib'], 'run from a subfolder')
    for (const args of [['T2', 'main'], ['T1', 'missing-ref'], []]) assert.equal(run(...args).status, 2, args.join())
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
