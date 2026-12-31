import test from 'node:test'
import { compare, controls } from './fixtures/panel-observer.mjs'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeJsonAtomic } from '../src/atomic.mjs'
import { createReader } from '../src/panel.mjs'
import { localAuthority, resumeDelivery } from '../src/local-authority.mjs'
import { changeTasks, claimCoordinator, confirmPublication, currentLease, beginPublisherBatch,
  publisherProgress, handoffCut, manageAttempt, statePaths, withStateLock, writerAvailability,
  LeaseError } from '../src/coordinator.mjs'

const hash = data => createHash('sha256').update(data).digest('hex')
const read = path => JSON.parse(readFileSync(path))
const bytes = dir => readdirSync(dir).sort().map(f => [f, hash(readFileSync(join(dir, f)))])
// A refused Core request still rotates the released lock. Panel reads must not.
const records = dir => bytes(dir).map(([name, value]) => [/^state\.lock\.\d+$/.test(name) ? 'lock' : name, value])
const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const target = 'refs/heads/result', marker = 'refs/operations/emit'

// The two refs share a Git transaction. Count successful updates independently of the panel.
function destination(root) {
  const cwd = join(root, 'destination')
  mkdirSync(cwd)
  const env = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Fixture', GIT_COMMITTER_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@localhost', GIT_COMMITTER_EMAIL: 'fixture@localhost' }
  const git = (args, input) => execFileSync('git', args, { cwd, env, input, encoding: 'utf8' }).trim()
  git(['init', '--bare', '--quiet', '--object-format=sha1'])
  const tree = git(['mktree'], '')
  const base = git(['commit-tree', tree, '-m', 'base'])
  const commit = git(['commit-tree', tree, '-p', base, '-m', 'candidate'])
  git(['update-ref', '--create-reflog', target, base])
  const rows = ref => readFileSync(join(cwd, 'logs', ref), 'utf8').trim().split('\n').map(line => line.split(' ').slice(0, 2))
  const observe = () => {
    assert.deepEqual(rows(target), [['0'.repeat(40), base], [base, commit]])
    assert.deepEqual(rows(marker), [['0'.repeat(40), commit]])
    assert.equal(readFileSync(join(cwd, 'sends'), 'utf8'), 'emit\n')
    const head = git(['rev-parse', target]), recorded = git(['rev-parse', marker])
    assert.equal(head, commit)
    assert.equal(recorded, commit)
    return { head, marker: recorded }
  }
  return { cwd, env, base, commit, observe }
}

function interrupt(dir, repo, token, intent) {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { appendFileSync, readFileSync } from 'node:fs'
    import { execFileSync } from 'node:child_process'
    import { manageAttempt } from '${new URL('../src/coordinator.mjs', import.meta.url)}'
    const { dir, token, intent, marker } = JSON.parse(readFileSync(0))
    manageAttempt(dir, { token, resolve: () => ({ ...intent, action: 'publish' }),
      compareAndSwap(binding, commit) {
        appendFileSync('sends', binding.operationId + '\\n')
        const edits = ['start', 'update ' + binding.target + ' ' + commit + ' ' + binding.base,
          'create ' + marker + ' ' + commit, 'prepare', 'commit', '']
        execFileSync('git', ['update-ref', '--create-reflog', '--stdin'], { input: edits.join('\\n') })
        process.kill(process.pid, 'SIGKILL')
      } })
  `], { cwd: repo.cwd, env: repo.env, input: JSON.stringify({ dir, token, intent, marker }), timeout: 15000 })
  assert.ifError(child.error)
  assert.equal(child.signal, 'SIGKILL', String(child.stderr))
  return { pid: child.pid, signal: child.signal }
}

async function rehearse(t, from, to) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tm-d6-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'publisher'), source = join(root, 'telemetry')
  mkdirSync(dir)
  mkdirSync(source)
  const repo = destination(root), paths = statePaths(dir), ids = ['T']
  const route = { project: 'product', run: 'transfer', from, to }
  let clock = Date.now()
  const options = { dir, observer: { dir: source, ...route }, now: () => clock }
  const reader = createReader(options), trace = [], keys = new Map()
  const locked = fn => withStateLock(dir, fn)
  const manifest = join(root, 'original.json')
  let pinned
  const batch = () => {
    assert.equal(hash(readFileSync(manifest)), pinned)
    return read(manifest)
  }
  const progress = () => locked(() => publisherProgress(dir, ids, batch().checkpoint))
  const raw = () => readFileSync(paths.log, 'utf8').trim().split('\n').map(JSON.parse)
  const worker = spawn(process.execPath, ['-e', "process.stdout.write('ready');setInterval(()=>{},1000)"],
    { cwd: root, env: { PATH: process.env.PATH }, timeout: 60000 })
  t.after(() => { if (worker.exitCode === null && worker.signalCode === null) worker.kill() })
  await once(worker, 'spawn')
  assert.equal(String((await once(worker.stdout, 'data'))[0]), 'ready')
  const binding = { taskId: 'T', operationId: 'emit', epoch: 1, harness: 'fixture', slot: 'slot-' + worker.pid,
    artifact: 'candidate', base: repo.base, target, digest: hash(repo.commit) }
  const intent = { binding, verified: true, commit: repo.commit, evidence: 'checked' }
  const permitted = () => locked(() => [...keys].filter(([, token]) => {
    try { writerAvailability(dir, token, { requireLease: true }); return true }
    catch (e) { if (!(e instanceof LeaseError)) throw e; return false }
  }).map(([name]) => name))
  const emit = (handoff, watcher = 'watching') => writeJsonAtomic(join(source, 'observation.json'),
    { ...route, publisher: dir, source, at: ++clock, watcher, handoff })
  function capture(stage, state, owner = null) {
    const writers = permitted()
    assert.deepEqual(writers, owner ? [owner] : [])
    const before = [bytes(dir), bytes(source)]
    const view = reader.state(), again = createReader(options).state()
    assert.deepEqual(view, again)
    assert.equal(view.availability.coordinator.state, state)
    assert.equal(view.obligations?.held, reader.stats().alwaysOn.obligations?.held)
    for (const key of keys.values()) assert.ok(!JSON.stringify(view).includes(key))
    assert.deepEqual([bytes(dir), bytes(source)], before)
    const sample = { stage, view, writers, time: clock }
    if (pinned) {
      const p = progress(), cut = locked(() => handoffCut(dir))
      const rows = raw().filter(e => e.attemptV1)
      for (const e of rows) assert.deepEqual(e.attemptV1, binding)
      const count = type => rows.filter(e => e.type === type).length
      assert.equal(count('task_dispatched'), 1)
      assert.equal(count('task_completed'), 1)
      const receipts = count('attempt_published'), releases = count('attempt_released')
      assert.deepEqual(cut.openTasks, p.openTasks)
      assert.deepEqual(p.unpublished, receipts ? [] : ids)
      assert.deepEqual(p.held, releases ? [] : ids)
      assert.deepEqual([view.obligations.unpublished, view.obligations.held], [1 - receipts, 1 - releases])
      const stopped = worker.signalCode === 'SIGTERM'
      assert.equal(stopped, stage === 'released')
      assert.equal(worker.exitCode, null)
      if (!stopped) assert.equal(worker.signalCode, null)
      Object.assign(sample, { receipts, releases, stopped })
    }
    trace.push(sample)
  }
  const run = (token, command, ...args) => spawnSync(process.execPath, [cli, command, dir, ...args],
    { env: { PATH: process.env.PATH, HOME: root, TM_LEASE: token }, timeout: 10000 })
  function refuse(token) {
    const before = records(dir)
    for (const command of [['coordinate', 'add', '{"id":"rejected"}'], ['heartbeat'], ['discovery-record', '{}']]) {
      const result = run(token, ...command)
      assert.equal(result.status, 3)
      assert.deepEqual(records(dir), before)
    }
  }

  capture('unknown', 'unknown')
  writeJsonAtomic(paths.availability, { coordinator: null })
  capture('vacant', 'vacant')
  const { token } = claimCoordinator(dir, from, { sessionId: 'old' })
  keys.set(from, token)
  changeTasks(dir, { action: 'add', item: { id: 'T', title: 'T' } }, { token })
  for (const action of ['dispatch', 'accept']) manageAttempt(dir, { token, resolve: () => ({ ...intent, action }) })
  locked(() => writeJsonAtomic(manifest, { ids, checkpoint: beginPublisherBatch(dir, ids).checkpoint }))
  pinned = hash(readFileSync(manifest))
  const accepted = progress()
  capture('accepted', 'active', from)
  const loss = interrupt(dir, repo, token, intent)
  assert.notEqual(loss.pid, worker.pid)
  repo.observe()
  assert.deepEqual(progress(), accepted)
  emit(null, 'silent')
  capture('interrupted', 'active', from)
  const tx = localAuthority(dir, { token, sessionId: 'old', deliver: () => { throw Error('reply lost') } })
    .prepare({ id: route.run, from, to })
  assert.deepEqual(tx.offer.openTasks, ids)
  emit({ phase: 'verify', status: 'running', rehearsal: true })
  capture('prepared', 'active', from)
  assert.equal(tx.moveLease(structuredClone(tx.offer), 'next'), 'committed')
  const grant = currentLease(dir)
  keys.set(to, grant.token)
  assert.equal(await tx.deliver(), 'delivery_pending')
  emit({ phase: 'switch', status: 'failed', outcome: 'uncertain', rehearsal: true }, 'unknown')
  capture('uncertain', 'delivery_pending')
  refuse(token)
  refuse(grant.token)
  clock += 10001
  capture('stale', 'delivery_pending')
  emit({ phase: 'switch', status: 'failed', outcome: 'delivery_pending', rehearsal: true })
  capture('pending', 'delivery_pending')
  let delivered
  assert.equal(await resumeDelivery(dir, (recipient, value) => {
    assert.deepEqual(recipient, { holder: to, grantId: grant.grantId, sessionId: 'next' })
    delivered = value
    return true
  }, grant.grantId), 'delivered')
  assert.ok(delivered === grant.token && delivered !== token)
  assert.equal(run(delivered, 'heartbeat').status, 0)
  assert.equal(read(join(dir, 'coordinator-alive.json')).mark, hash(to + ':' + delivered))
  refuse(token)
  emit({ phase: 'drain', status: 'concluded', rehearsal: true })
  capture('resumed', 'active', to)
  assert.deepEqual(progress(), accepted)
  const confirm = (key, receipt) => confirmPublication(dir, { token: key, ...batch(),
    resolve: () => ({ ...intent, action: 'confirmPublication' }),
    readReceipt: () => ({ binding, commit: intent.commit, ...receipt, final: 'APPLIED_FINAL', inTransit: false, refused: false }) })
  const before = records(dir)
  assert.throws(() => confirm(token, repo.observe()), LeaseError)
  assert.throws(() => confirm(delivered, { ...repo.observe(), marker: repo.base }), /publication unconfirmed/)
  assert.deepEqual(records(dir), before)
  assert.equal(confirm(delivered, repo.observe()).status, 'published')
  capture('confirmed', 'active', to)
  const exit = once(worker, 'exit')
  assert.ok(worker.kill('SIGTERM'))
  assert.deepEqual(await exit, [null, 'SIGTERM'])
  const stopProof = binding.slot + '/' + worker.signalCode
  const release = key => manageAttempt(dir, { token: key, resolve: () => ({ ...intent, action: 'release',
    disposition: 'stopped', proof: stopProof }) })
  assert.throws(() => release(token), LeaseError)
  assert.equal(release(delivered).status, 'released')
  capture('released', 'active', to)
  assert.deepEqual(progress().openTasks, [])
  assert.equal(progress().lastSeq, accepted.lastSeq + 2)
  assert.deepEqual(raw().slice(-2).map(e => e.type), ['attempt_published', 'attempt_released'])
  assert.equal(raw().at(-1).proof, stopProof)
  repo.observe()
  return trace
}

for (const [from, to] of [['codex', 'claude'], ['claude', 'codex']]) {
  test('C1 C2 recover ' + from + ' to ' + to, { skip: process.platform === 'win32' }, async t => {
    const trace = await rehearse(t, from, to)
    assert.deepEqual(trace.map(x => x.stage), ['unknown', 'vacant', 'accepted', 'interrupted', 'prepared',
      'uncertain', 'stale', 'pending', 'resumed', 'confirmed', 'released'])
    compare(trace, from, to)
    controls(trace, from, to)
  })
}

test('C3 pilot instructions preserve separate host checks and outstanding scope', () => {
  const guide = readFileSync(new URL('../docs/panel-pilot.md', import.meta.url), 'utf8')
  const table = guide.split('\n').filter(row => row.startsWith('|')).map(row => row.split('|').slice(1, -1).map(x => x.trim()))
  assert.deepEqual(table[0], ['Simulated route', 'Frames', 'Sends', 'Ref effects', 'Receipts', 'Releases', 'Retired CLI writes', 'Final holds'])
  assert.deepEqual(table.slice(2), ['Codex to Claude', 'Claude to Codex'].map(route => [route, '11', '1', '1', '1', '1', '0', '0']))
  for (const fact of ['test/panel-continuity.test.mjs', 'physical browser', 'trusted',
    'unrelated source', 'TM-147 stays blocked', '#285', '#286']) assert.ok(guide.includes(fact))
})
