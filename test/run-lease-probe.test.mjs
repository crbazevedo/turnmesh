import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { claimCoordinator, changeTasks, coordinatorStatus, statePaths } from '../src/coordinator.mjs'
import { readEvents } from '../src/events.mjs'

const CLI = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
test('probe: standalone CLI run uses its own log even when the shared coordinator lease is held', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tm-lease-probe-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'project'), state = join(repo, '.turnmesh'), home = join(root, 'home')
  mkdirSync(repo); mkdirSync(home)
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: root, LANG: 'C',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
  const cmd = (bin, args, extra = {}) => {
    const r = spawnSync(bin, args, { cwd: repo, env: { ...env, ...extra }, encoding: 'utf8', timeout: 30000 })
    assert.equal(r.error, undefined)
    return r
  }
  const git = (...args) => {
    const r = cmd('git', args)
    assert.equal(r.status, 0, r.stderr)
    return r.stdout.trim()
  }
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'fixture@local')
  git('config', 'user.name', 'Synthetic fixture')
  writeFileSync(join(repo, '.gitignore'), '.turnmesh/\n')
  writeFileSync(join(repo, 'app.txt'), 'original\n')
  git('add', '-A'); git('commit', '-qm', 'base')
  const initialHead = git('rev-parse', 'HEAD')
  const { token } = claimCoordinator(state, 'other-coordinator')
  changeTasks(state, { action: 'add', item: { id: 'probe', title: 'Probe', status: 'pronta' } }, { token })
  const paths = statePaths(state)
  const digest = () => Object.fromEntries(['availability','pointers','log','snapshot'].map(k => [
    k, createHash('sha256').update(readFileSync(paths[k])).digest('hex')
  ]))
  const before = digest()
  const file = join(root, 'tasks.json')
  writeFileSync(file, JSON.stringify({
    tools: { claude: { bin: process.execPath, args: ['-e',
      "require('node:fs').writeFileSync('app.txt', process.argv[1] + '\\n'); console.log('STANDIN_EXECUTED')",
      '{prompt}'], capacity: 1 } },
    minutes: 0.25, tasks: [{ id: 'probe', prompt: 'synthetic-result', files: ['app.txt'] }]
  }))
  const cli = (args, extra) => cmd(process.execPath, [CLI, ...args], extra)
  const wrong = { TM_LEASE: 'incorrect-fixture' }
  const dry = cli(['run', file])
  assert.equal(dry.status, 0, dry.stderr)
  assert.match(dry.stdout, /Nothing was started/)
  assert.equal(existsSync(join(root, 'project-turnmesh')), false)
  const denied = [cli(['coordinate', state, 'start', 'probe', 'claude']),
    cli(['coordinate', state, 'start', 'probe', 'claude'], wrong)]
  for (const r of denied) {
    assert.equal(r.status, 3, r.stderr)
    assert.match(r.stderr, /lease held by other-coordinator/)
  }
  assert.deepEqual(digest(), before)
  const observations = []
  for (const [mode, extra] of [['missing', {}], ['wrong', wrong]]) {
    const r = cli(['run', file, '--yes'], extra)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.match(r.stdout, /started\s+probe \(claude\)/)
    assert.match(r.stdout, /DONE\s+probe/)
    const log = r.stdout.match(/Log: (.+\/events\.jsonl)/)?.[1]
    const folder = r.stdout.match(/changes in (.+)/)?.[1]
    const output = r.stdout.match(/what it said: (.+)/)?.[1]
    assert.ok(log?.startsWith(join(root, 'project-turnmesh') + '/'))
    assert.ok(folder?.startsWith(join(root, 'project-turnmesh') + '/'))
    assert.ok(output?.startsWith(join(root, 'project-turnmesh') + '/'))
    assert.match(readFileSync(output, 'utf8'), /STANDIN_EXECUTED/)
    assert.equal(readFileSync(join(folder, 'app.txt'), 'utf8'), 'synthetic-result\n')
    const events = readEvents(log)
    const dispatches = events.filter(e => e.type === 'task_dispatched' && e.taskId === 'probe').length
    const completions = events.filter(e => e.type === 'task_completed' && e.taskId === 'probe').length
    assert.equal(dispatches, 1)
    assert.equal(completions, 1)
    assert.deepEqual(digest(), before)
    assert.equal(git('rev-parse', 'HEAD'), initialHead)
    assert.equal(readFileSync(join(repo, 'app.txt'), 'utf8'), 'original\n')
    assert.equal(coordinatorStatus(state).coordinator, 'other-coordinator')
    assert.equal(coordinatorStatus(state).active.length, 0)
    observations.push({ tokenMode: mode, runExit: r.status, dispatches, completions,
      standInRan: true, isolatedArtifact: true, sharedStateUnchanged: true, mainUnchanged: true })
  }
  assert.equal(readEvents(paths.log).filter(e => e.type === 'task_dispatched').length, 0)
  const accepted = cli(['coordinate', state, 'start', 'probe', 'claude'], { TM_LEASE: token })
  assert.equal(accepted.status, 0, accepted.stderr)
  assert.equal(coordinatorStatus(state).active.length, 1)
  t.diagnostic(JSON.stringify({ dryPlanExit: dry.status, dryCreatedRun: false,
    coordinateMissingExit: denied[0].status, coordinateWrongExit: denied[1].status,
    coordinateCorrectExit: accepted.status, sharedDispatchBeforeCorrect: 0, observations }))
})
