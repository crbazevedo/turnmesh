import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync, execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify, isDeepStrictEqual } from 'node:util'
import { changeTasks, claimCoordinator, coordinatorStatus, statePaths } from '../src/coordinator.mjs'
import { inspectEventLog, readEvents, projectState } from '../src/events.mjs'

const moduleURL = new URL('../src/coordinator.mjs', import.meta.url).href
const worker = () => readFileSync(new URL('./fixtures/coordinator-crash-worker.txt', import.meta.url), 'utf8')
const exec = promisify(execFile)
const ready = ['pronta', 'pronta']
const running = ['em_curso', 'em_curso']
const partial = ['em_curso', 'pronta']
const at = () => '2026-01-01T00:00:00Z'

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tm-crash-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { token } = claimCoordinator(dir, 'fixture')
  for (const id of ['A', 'B']) {
    changeTasks(dir, { action: 'add', item: { id, title: id, status: 'pronta' } }, { token, now: at })
  }
  const p = statePaths(dir)
  return { dir, p, token, lease: readFileSync(p.availability) }
}

const args = (f, mode, cut = 'none') => ['--input-type=module', '-e', worker(), moduleURL, f.dir, mode, cut]
const options = f => ({ encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL',
  env: { ...process.env, TM_CRASH_TEST_LEASE: f.token } })
const hashFiles = dir => readdirSync(dir).sort().map(name =>
  [name, createHash('sha256').update(readFileSync(join(dir, name))).digest('hex')])
const statuses = items => ['A', 'B'].map(id => items.find(x => x.id === id)?.status)

function observe(f) {
  const integrity = inspectEventLog(f.p.log)
  assert.equal(integrity.status, 'clean', JSON.stringify(integrity))
  const events = readEvents(f.p.log)
  const replay = projectState(events)
  const snapshot = JSON.parse(readFileSync(f.p.snapshot, 'utf8'))
  const pointers = JSON.parse(readFileSync(f.p.pointers, 'utf8'))
  return {
    seqs: events.map(e => e.seq),
    snapshotSeq: snapshot.lastSeq,
    replay: statuses(replay.tasks),
    snapshot: statuses(snapshot.tasks),
    pointers: statuses(pointers.items),
    snapshotMatches: isDeepStrictEqual(snapshot, replay),
    attempts: ['A', 'B'].map(id => replay.tasks.find(x => x.id === id)?.attempts),
    dispatches: ['A', 'B'].map(id => events.filter(e => e.type === 'task_dispatched' && e.taskId === id).length)
  }
}

function startNormally(f) {
  const result = spawnSync(process.execPath, args(f, 'start'), options(f))
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.signal, null)
}

async function interrupt(f, cut) {
  const child = spawn(process.execPath, args(f, 'start', cut), {
    ...options(f), stdio: ['ignore', 'pipe', 'pipe']
  })
  let stdout = '', stderr = ''
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  const closed = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve({ code, signal }))
  })
  const marker = new Promise((resolve, reject) => {
    child.stdout.setEncoding('utf8').on('data', chunk => {
      stdout += chunk
      if (stdout.includes('\n')) resolve(stdout.split('\n')[0])
    })
    closed.then(exit => reject(new Error('writer exited before cut: ' + JSON.stringify(exit) + stderr)), reject)
  })
  try {
    assert.equal(await marker, 'CUT ' + cut)
    const hashes = hashFiles(f.dir)
    const view = observe(f)
    const expected = coordinatorStatus(f.dir)
    const reads = await Promise.all([0, 1].map(() => exec(process.execPath, args(f, 'read'), options(f))))
    for (const reader of reads) assert.deepEqual(JSON.parse(reader.stdout), expected)
    assert.deepEqual(expected.active, [])
    assert.equal(expected.lastSeq, view.seqs.at(-1))
    assert.deepEqual(hashFiles(f.dir), hashes, 'readers changed state')
    assert.equal(child.kill('SIGKILL'), true)
    const exit = await closed
    assert.deepEqual(exit, { code: null, signal: 'SIGKILL' })
    assert.equal(stderr, '')
    assert.equal(stdout, 'CUT ' + cut + '\n')
    assert.deepEqual(observe(f), view, 'cut and crash state differ')
    assert.deepEqual(readFileSync(f.p.availability), f.lease)
    return { exit, view }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await closed
  }
}

test('no-crash control agrees and dispatches each task once', t => {
  const f = setup(t)
  assert.deepEqual(observe(f), {
    seqs: [1, 2], snapshotSeq: 2, replay: ready, snapshot: ready, pointers: ready,
    snapshotMatches: true, attempts: [0, 0], dispatches: [0, 0]
  })
  startNormally(f)
  assert.deepEqual(observe(f), {
    seqs: [1, 2, 3, 4], snapshotSeq: 4, replay: running, snapshot: running, pointers: running,
    snapshotMatches: true, attempts: [1, 1], dispatches: [1, 1]
  })
  assert.deepEqual(readFileSync(f.p.availability), f.lease)
})

const cuts = [
  ['after-first-append', [1, 2, 3], partial, ready, 2, false, [1, 0], [2, 1]],
  ['after-all-appends', [1, 2, 3, 4], running, ready, 2, false, [1, 1], [2, 2]],
  ['after-snapshot', [1, 2, 3, 4], running, running, 4, true, [1, 1], [2, 2]],
  ['before-pointers', [1, 2, 3, 4], running, running, 4, true, [1, 1], [2, 2]]
]
for (const [cut, seqs, replay, snapshot, snapshotSeq, snapshotMatches, attempts, retryCounts] of cuts) {
  test('characterize crash ' + cut + ' and restart with the same operation', async t => {
    const f = setup(t)
    const before = await interrupt(f, cut)
    assert.deepEqual(before.view, {
      seqs, snapshotSeq, replay, snapshot, pointers: ready,
      snapshotMatches, attempts, dispatches: attempts
    }, 'baseline divergence changed; investigate before updating the characterization')
    startNormally(f)
    const last = seqs.length + 2
    const after = observe(f)
    assert.deepEqual(after, {
      seqs: Array.from({ length: last }, (_, i) => i + 1),
      snapshotSeq: last, replay: running, snapshot: running, pointers: running,
      snapshotMatches: true, attempts: retryCounts, dispatches: retryCounts
    })
    assert.deepEqual(readFileSync(f.p.availability), f.lease)
    t.diagnostic(JSON.stringify({ cut, ...before, after, readers: 2 }))
  })
}

test('characterization refuses corrupt tails without changing bytes', t => {
  for (const tail of [Buffer.from('{"seq":3,'), Buffer.from([0x7b, 0xc3])]) {
    const f = setup(t)
    appendFileSync(f.p.log, tail)
    const hashes = hashFiles(f.dir)
    assert.equal(inspectEventLog(f.p.log).status, 'corrupt')
    assert.throws(() => observe(f), /corrupt/)
    assert.deepEqual(hashFiles(f.dir), hashes)
  }
})
