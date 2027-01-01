import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadDecisions } from '../src/decide.mjs'
import { loadRoutines } from '../src/routines.mjs'
import { createPanel, writeSample } from '../src/panel.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = name => readFileSync(join(root, name), 'utf8')
const cli = join(root, JSON.parse(read('package.json')).bin.turnmesh)

test('C2 the CLI loads its bundled resources from a different working directory', async t => {
  const space = mkdtempSync(join(tmpdir(), 'tm smoke '))
  t.after(() => rmSync(space, { recursive: true, force: true }))
  const cwd = join(space, 'practice')
  mkdirSync(cwd)
  const env = { HOME: space, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' }
  const run = (bin, args) => execFileSync(bin, args, { cwd, env, encoding: 'utf8', timeout: 30000 })
  const call = (...args) => run(process.execPath, [cli, ...args])
  assert.match(call('--help'), /Usage: turnmesh/)
  assert.match(call('demo'), /rehearsed outage/)
  assert.equal(JSON.parse(call('roadmap', 'validate')).ok, true)
  assert.equal(call('roadmap', 'export-md'), read('BACKLOG.md'))
  assert.equal(JSON.parse(call('cascade-plan')).ok, true)
  assert.ok(JSON.parse(call('rituals', 'validate')).count > 0)
  assert.ok(Array.isArray(JSON.parse(call('rca', 'offline example')).matchedModes))
  assert.ok(loadRoutines().length)
  assert.ok(loadDecisions(join(root, 'kb/decisions.json')).questions.length)

  const sample = join(space, 'sample')
  mkdirSync(sample)
  writeSample(sample)
  const server = createPanel({ dir: sample, sample: true })
  await new Promise((resolve, reject) => server.on('error', reject).listen(0, '127.0.0.1', resolve))
  try {
    const page = await fetch('http://127.0.0.1:' + server.address().port + '/')
    assert.equal(page.status, 200)
    assert.match(await page.text(), /TurnMesh/)
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
})

test('C2 the synthetic task runs in a disposable Git project', { skip: process.platform === 'win32' }, t => {
  const dir = mkdtempSync(join(tmpdir(), 'tm exercise '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cwd = join(dir, 'practice')
  mkdirSync(cwd)
  const env = { HOME: dir, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' }
  const run = (bin, ...args) => execFileSync(bin, args, { cwd, env, encoding: 'utf8', timeout: 30000 })
  run('git', 'init', '-q')
  run('git', '-c', 'user.name=Exercise', '-c', 'user.email=example@localhost', 'commit', '--allow-empty', '-qm', 'start')
  const path = join(root, 'examples/tasks.json')
  const input = JSON.parse(read('examples/tasks.json'))
  const program = "require('node:fs').writeFileSync('NOTES.md', 'one\\ntwo\\nthree\\n')"
  assert.deepEqual(input.tools, { practice: { bin: 'node', args: ['-e', program, '{prompt}'] } })
  assert.deepEqual(input.tasks, [{ id: 'notes', prompt: 'Create a practice note', files: ['NOTES.md'], check: ['test', '-s', 'NOTES.md'] }])
  assert.match(run(process.execPath, cli, 'run', path), /Nothing was started/)
  const result = run(process.execPath, cli, 'run', path, '--yes')
  assert.match(result, /DONE +notes[\s\S]+check passed/)
  const folder = result.match(/changes in (.+)/)[1]
  assert.equal(readFileSync(join(folder, 'NOTES.md'), 'utf8'), 'one\ntwo\nthree\n')
  assert.equal(existsSync(join(cwd, 'NOTES.md')), false)
})
