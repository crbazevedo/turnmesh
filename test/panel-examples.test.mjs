import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bindObserver } from '../src/panel-observer.mjs'

const cwd = fileURLToPath(new URL('../', import.meta.url))
const read = file => readFileSync(join(cwd, file), 'utf8')
const guide = read('docs/panel.md')
const blocks = Array.from(guide.matchAll(/^```(?:sh|bash|js)\n([\s\S]*?)^```/gm), m => m[1].trim())
const skip = process.platform === 'win32' && 'POSIX examples'

function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'tm panel ')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const dirs = ['ordinary', 'publisher', 'source'].map(name => join(home, name))
  for (const dir of dirs) mkdirSync(dir)
  for (const dir of dirs.slice(0, 2)) writeFileSync(join(dir, 'events.jsonl'), '')
  return { PATH: process.env.PATH, HOME: home, PROJECT_DIR: cwd, STATE_DIR: dirs[0], PUBLISHER_DIR: dirs[1], OBSERVER_DIR: dirs[2] }
}

async function serve(t, command, env) {
  assert.match(command, /^node src\/cli\.mjs panel /)
  const child = spawn('sh', ['-ec', 'exec ' + command + ' --port 0'], { cwd, env, timeout: 10000 })
  t.after(() => child.kill())
  let error = ''
  child.stderr.on('data', data => { error += data })
  const url = await new Promise((resolve, reject) => {
    child.stdout.once('data', data => resolve(String(data).match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0]))
    child.on('error', reject)
    child.on('close', () => reject(Error(error)))
  })
  assert.ok(url)
  const response = await fetch(url + 'api/state')
  assert.equal(response.status, 200)
  return response.json()
}

test('C1 ordinary panel uses the supplied private state folder', { skip }, async t => {
  assert.doesNotMatch(guide, /(?:panel|coordinate|gh-history) \.turnmesh|\.\/publisher|\.\/telemetry/)
  assert.ok(guide.includes('outside every checkout') && guide.includes('authenticated') && guide.includes('settings.json'))
  assert.match(guide, /gh-history "\$\{STATE_DIR:\?\}\/gh-history.json"/)
  const command = blocks.find(x => x.includes('STATE_DIR') && x.includes(' panel '))
  const data = await serve(t, command, fixture(t))
  assert.equal(data.observer, undefined)
})

test('C2 observation is disjoint and accepts the disposable rehearsal only at the source', { skip }, async t => {
  const env = fixture(t)
  const code = blocks.find(x => x.includes('writeJsonAtomic'))
  assert.ok(code?.includes('bindObserver'))
  const run = overrides => spawnSync(process.execPath, ['--input-type=module', '-e', code],
    { cwd, env: { ...env, ...overrides }, encoding: 'utf8', timeout: 10000 })
  const nested = join(env.PUBLISHER_DIR, 'inside')
  mkdirSync(nested)
  for (const dir of [env.PUBLISHER_DIR, nested, env.HOME, '']) assert.notEqual(run({ OBSERVER_DIR: dir }).status, 0)
  assert.deepEqual(readdirSync(nested), [])
  assert.deepEqual(readdirSync(env.PUBLISHER_DIR).sort(), ['events.jsonl', 'inside'])
  assert.deepEqual(readdirSync(env.HOME).sort(), ['ordinary', 'publisher', 'source'])
  const result = run({})
  assert.equal(result.status, 0, result.stderr)
  const record = JSON.parse(readFileSync(join(env.OBSERVER_DIR, 'observation.json')))
  const binding = { dir: env.OBSERVER_DIR, project: 'product', run: 'trial1', from: 'codex', to: 'claude' }
  assert.equal(bindObserver(env.PUBLISHER_DIR, binding, () => record.at)().observer.status, 'fresh')
  const data = await serve(t, blocks.find(x => x.includes('--observer')), env)
  assert.ok(['fresh', 'stale'].includes(data.observer.status))
})

test('C3 current storage and future plans are separate in the guides', () => {
  const architecture = read('docs/architecture.md')
  assert.ok(architecture.includes('## Where records live'))
  for (const term of ['standalone', 'publisher', 'observation.json', 'design target']) assert.ok(architecture.includes(term), term)
  assert.ok(read('docs/README.md').includes('architecture.md#where-records-live'))
  assert.ok(read('AGENTS.md').includes('outside every checkout'))
})
