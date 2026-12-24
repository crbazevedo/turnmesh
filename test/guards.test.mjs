import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { checkSliceConsistency } from '../src/check-slice.mjs'
import { checkReadme } from '../src/readme-check.mjs'
import { scanSecrets } from '../src/secret-scan.mjs'

// Built in pieces, so that this file passes the scan itself.
const TOKEN = ['ghp', 'a'.repeat(36)].join('_')
const HOME = ['', 'Users', 'someone', 'x'].join('/')

function folder(t, files = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'turnmesh-guards-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
  return dir
}

test('the secret scan reads large files', (t) => {
  const dir = folder(t, { 'logs/big.log': 'x '.repeat(400_000) + TOKEN, 'small.txt': 'fine' })
  const res = scanSecrets(dir)
  assert.deepEqual([res.ok, res.findings.map((f) => [f.file, f.rule])], [false, [['logs/big.log', 'SEC-TOKEN']]])
})

test('the secret scan reads UTF-16 text', (t) => {
  const dir = folder(t, { 'notes.txt': Buffer.from(`\ufefftoken=${TOKEN}\r\n`, 'utf16le') })
  assert.equal(scanSecrets(dir).findings[0]?.rule, 'SEC-TOKEN')
})

test('the secret scan reads NUL-separated text and has no exempt file', (t) => {
  const dir = folder(t, { 'env.dump': `NAME=build\0${TOKEN}\0END=1`, 'src/secret-scan.mjs': TOKEN })
  assert.deepEqual(scanSecrets(dir).findings.map((f) => f.file).sort(), ['env.dump', join('src', 'secret-scan.mjs')])
})

test('one very long line is scanned quickly', (t) => {
  const dir = folder(t, { 'bundle.js': 'a'.repeat(3_000_000) })
  const start = Date.now()
  assert.equal(scanSecrets(dir).ok, true)
  assert.ok(Date.now() - start < 5000, `took ${Date.now() - start} ms`)
})

test('what was not scanned is never reported as clean', (t) => {
  const dir = folder(t, { 'locked.txt': TOKEN, 'image.png': 'binary' })
  symlinkSync(HOME, join(dir, 'link'))
  symlinkSync('.', join(dir, 'loop'))
  assert.deepEqual(scanSecrets(dir).skippedBinary, ['image.png'])
  assert.ok(scanSecrets(dir).findings.some((f) => f.file === 'link' && f.rule === 'SEC-PATH'), 'git publishes the path a link stores')
  chmodSync(join(dir, 'locked.txt'), 0)
  if (process.getuid?.() === 0) return // root can read everything
  rmSync(join(dir, 'link'))
  const res = scanSecrets(dir)
  assert.deepEqual([res.ok, res.findings, res.unread], [false, [], [{ file: 'locked.txt', reason: 'EACCES' }]])
})

test('a check started through a linked folder still runs', (t) => {
  const dir = folder(t, { 'bad/leak.txt': TOKEN, 'bad/README.md': '91/91' })
  symlinkSync(process.cwd(), join(dir, 'repo'), 'dir')
  const run = (script, target) => spawnSync(process.execPath, [join(dir, 'repo/src', script), join(dir, target)], { encoding: 'utf8' })
  for (const [script, target] of [['secret-scan.mjs', 'bad'], ['check-slice.mjs', 'bad'], ['readme-check.mjs', 'bad/README.md']]) assert.equal(run(script, target).status, 1, script)
  assert.notEqual(run('readiness.mjs', 'bad').stdout, '')
})

test('check-slice compares the version when run from inside the folder', (t) => {
  const dir = folder(t, { '1.2.3/package.json': '{"version":"1.2.4"}' })
  const cli = spawnSync(process.execPath, [resolve('src/check-slice.mjs'), '.'], { cwd: join(dir, '1.2.3'), encoding: 'utf8' })
  assert.deepEqual([cli.status, JSON.parse(cli.stdout).folder], [1, '1.2.3'])
})

test('check-slice accepts a test file only by its full name', (t) => {
  const missing = (script) => checkSliceConsistency(folder(t, {
    'package.json': JSON.stringify({ version: '1.0.0', scripts: { test: script } }), 'test/scan.test.mjs': '', 'test/secret-scan.test.mjs': ''
  })).errors.map((e) => e.split('/').pop())
  assert.deepEqual(missing('node --test test/secret-scan.test.mjs'), ['scan.test.mjs'])
  assert.deepEqual(missing('node --test ./test/scan.test.mjs "test/secret-scan.test.mjs"'), [])
  for (const all of ['node --test', 'npm run lint && node --test --test-reporter=dot', 'node --test test/*.test.mjs', 'node --test "**/*.test.mjs"', 'NODE_ENV=test node --test', 'npx cross-env CI=1 node --test', 'node --test --test-reporter spec', 'node --import ./setup.mjs --test']) assert.deepEqual(missing(all), [], all)
  for (const none of ['node test/*.test.mjs', 'vitest test/*.test.mjs', '']) assert.equal(missing(none).length, 2, none)
  for (const lint of ['pnpm exec eslint', 'npx --yes prettier --check']) assert.deepEqual(missing(`${lint} test/*.test.mjs && node --test test/scan.test.mjs`), ['secret-scan.test.mjs'], lint)
  assert.deepEqual(missing('npx eslint test/*.test.mjs && node --test test/scan.test.mjs'), ['secret-scan.test.mjs'], 'linting is not running')
  assert.deepEqual(missing("node --test --test-coverage-exclude='test/*.test.mjs' test/scan.test.mjs"), ['secret-scan.test.mjs'], 'an option value is not a file to run')
  assert.deepEqual(missing('node --test --test-name-pattern="fast|smoke" test/scan.test.mjs'), ['secret-scan.test.mjs'], 'a | inside quotes does not end the command')
  assert.deepEqual(missing('node --test test/secret-*.test.mjs'), ['scan.test.mjs'])
  for (const other of ['other/', 'other/*.test.mjs', 'other/scan.test.mjs other/secret-scan.test.mjs']) assert.equal(missing(`node --test ${other}`).length, 2, other)
  assert.equal(missing('echo --test').length, 2)
})

test('check-slice reads an unquoted ** as the shell does', (t) => {
  const missing = (script, nested = 'test/unit/a.test.mjs') => checkSliceConsistency(folder(t, {
    'package.json': JSON.stringify({ version: '1.0.0', scripts: { test: script } }), 'test/top.test.mjs': '', [nested]: ''
  })).errors.map((e) => e.split(': ')[1])
  assert.deepEqual(missing('node --test test/**/*.test.mjs'), ['test/top.test.mjs'])
  assert.deepEqual(missing('node --test "test/**/*.test.mjs"'), [])
  assert.deepEqual(missing('node --test test/**/*.mjs', 'test/helpers/setup.mjs'), ['test/top.test.mjs'], 'the shell finds only the helper')
  assert.deepEqual(missing('node --test test/*.test.mjs'), ['test/unit/a.test.mjs'], 'tests in subfolders count too')
})

test('readme-check rejects typed test counts and leaves other numbers alone', () => {
  for (const text of ['91/91', 'All green (91/91).', '91/91 passing', '90/91 tests', '91 tests', '91 passed', '_91/91_', '__91 tests__', '**91/91**']) assert.equal(checkReadme(text).ok, false, text)
  for (const text of ['open 24/7', 'on 12/12/2026', 'a 1/2 split', 'docs/10/10/index.md', 'v1.10/10.2', 'Node 24']) assert.equal(checkReadme(text).ok, true, text)
})
