import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { admitTask, outOfScope, scopesOverlap } from '../src/contract.mjs'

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
