import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.excludesFile=/dev/null', ...args], { cwd, encoding: 'utf8' })
const markers = [
  '.turnmesh/events.jsonl', '.turnmesh/pointers.json', '.turnmesh/snapshot.json', '.turnmesh/gh-history.json',
  'events.jsonl', 'snapshot.json', 'coordinator-alive.json', 'decisions.jsonl', 'gh-history.json',
  'jobs/1/result', 'pointers.json', 'last-run.json', 'usage-ledger.jsonl', 'data.json.71.34514.new',
  'trace.log', 'tool.pid', 'run.tmp-21', '.env', '.env.production', '.DS_Store',
  'tasks.json', 'external-review.json', 'quota-samples.jsonl', 'backlog-samples.jsonl'
]
const fixture = t => {
  const dir = mkdtempSync(join(tmpdir(), 'ignore-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  copyFileSync(join(root, '.gitignore'), join(dir, '.gitignore'))
  for (const path of markers) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), '')
  }
  return dir
}
const trackedResidue = dir => git(dir, 'ls-files', '-ci', '--exclude-per-directory=.gitignore', '-z').split('\0').filter(Boolean)

test('C1: local files stay out of a fresh index', t => {
  const dir = fixture(t)
  git(dir, 'init', '-q')
  git(dir, 'add', '.')
  assert.deepEqual(git(dir, 'ls-files', '-z').split('\0').filter(Boolean), ['.gitignore'])
  git(dir, 'add', '-f', '.turnmesh/events.jsonl')
  assert.deepEqual(trackedResidue(dir), ['.turnmesh/events.jsonl'])
})

test('C2: no tracked file matches project exclusions', () => {
  if (existsSync(join(root, '.git'))) assert.deepEqual(trackedResidue(root), [])
  for (const name of ['comando', 'mesh', 'roadmap'])
    assert.equal(existsSync(join(root, 'docs/assets/turnmesh-' + name + '.png')), false)
  assert.ok(existsSync(join(root, 'docs/assets/panel-sample.png')))
})

test('C3: the offline package leaves private inputs behind', t => {
  const dir = fixture(t)
  for (const path of ['package.json', 'src/cli.mjs', 'panel/index.html', 'examples/tasks.json']) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    copyFileSync(join(root, path === 'examples/tasks.json' ? 'package.json' : path), join(dir, path))
  }
  const [pkg] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--offline', '--ignore-scripts'], { cwd: dir }))
  const paths = pkg.files.map(f => f.path)
  assert.deepEqual(paths.filter(p => markers.includes(p)), [])
  for (const path of ['src/cli.mjs', 'panel/index.html', 'examples/tasks.json']) assert.ok(paths.includes(path), path)
})
