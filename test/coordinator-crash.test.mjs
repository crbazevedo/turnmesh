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

// Run the original controls and the same cuts with a caller-owned ID.
function both(name, run) {
  for (const identified of [false, true]) {
    test(name + (identified ? ' with ID' : ' without ID'), t => run(t, { ...setup(t), identified }))
  }
}

function adapt(f, source) {
  if (!f.identified) return source
  const identified = source.replace("action: 'start'", "action: 'start', operationId: 'batch-1'")
  assert.notEqual(identified, source)
  return identified
}
const args = (f, mode, cut = 'none') => ['--input-type=module', '-e', adapt(f, worker()), moduleURL, f.dir, mode, cut]
const persisted = f => ['log', 'snapshot', 'pointers', 'availability'].map(k => readFileSync(f.p[k]))
const options = f => ({ encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL',
  env: { ...process.env, TM_CRASH_TEST_LEASE: f.token } })
const hashFiles = dir => readdirSync(dir).sort().map(name =>
  [name, createHash('sha256').update(readFileSync(join(dir, name))).digest('hex')])
const statuses = items => ['A', 'B'].map(id => items.find(x => x.id === id)?.status)

function observe(f) {
  const integrity = inspectEventLog(f.p.log)
  assert.equal(integrity.status, 'clean', JSON.stringify(integrity))
  return observeProjections(f)
}

// Used explicitly with the integrity result for the torn-append experiment.
function observeProjections(f) {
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
  return { code: result.status, signal: result.signal, acknowledged: result.stdout === 'ACK\n' }
}

async function interrupt(f, cut, { readView = observe, expectedActive = [] } = {}) {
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
    const view = readView(f)
    const expected = coordinatorStatus(f.dir)
    const reads = await Promise.all([0, 1].map(() => exec(process.execPath, args(f, 'read'), options(f))))
    for (const reader of reads) assert.deepEqual(JSON.parse(reader.stdout), expected)
    assert.deepEqual(expected.active, expectedActive)
    assert.equal(expected.lastSeq, view.seqs.at(-1))
    assert.deepEqual(hashFiles(f.dir), hashes, 'readers changed state')
    assert.equal(child.kill('SIGKILL'), true)
    const exit = await closed
    assert.deepEqual(exit, { code: null, signal: 'SIGKILL' })
    assert.equal(stderr, '')
    assert.equal(stdout, 'CUT ' + cut + '\n')
    assert.deepEqual(hashFiles(f.dir), hashes, 'writer changed state after the cut')
    assert.deepEqual(readView(f), view, 'cut and crash state differ')
    assert.deepEqual(readFileSync(f.p.availability), f.lease)
    return { exit, view, status: expected }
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

function retryRefused(f, pattern) {
  const data = () => ['log', 'snapshot', 'pointers', 'availability'].map(k => readFileSync(f.p[k]))
  const before = data()
  const result = spawnSync(process.execPath, args(f, 'start'), options(f))
  assert.ifError(result.error)
  assert.equal(result.status, 1, result.stdout + result.stderr)
  assert.equal(result.signal, null)
  assert.equal(result.stdout, '', 'a refusal must not acknowledge success')
  assert.match(result.stderr, pattern)
  assert.deepEqual(data(), before, 'refusal changed persisted data')
  assertReleased(f)
  return { code: result.status, signal: result.signal, acknowledged: false }
}

const cuts = [
  ['after-first-append', [1, 2, 3], partial, ready, 2, false, [1, 0], /snapshot.*pointers/],
  ['after-all-appends', [1, 2, 3, 4], running, ready, 2, false, [1, 1], /snapshot.*pointers/],
  ['after-snapshot', [1, 2, 3, 4], running, running, 4, true, [1, 1], /pointers/],
  ['before-pointers', [1, 2, 3, 4], running, running, 4, true, [1, 1], /pointers/]
]
for (const [cut, seqs, replay, snapshot, snapshotSeq, snapshotMatches, attempts, refusal] of cuts) {
  both('characterize crash ' + cut + ' and restart with the same operation', async (t, f) => {
    const before = await interrupt(f, cut)
    assert.deepEqual(before.view, {
      seqs, snapshotSeq, replay, snapshot, pointers: ready,
      snapshotMatches, attempts, dispatches: attempts
    }, 'baseline divergence changed; investigate before updating the characterization')
    const retry = retryRefused(f, refusal)
    const after = observe(f)
    assert.deepEqual(after, before.view)
    t.diagnostic(JSON.stringify({ cut, ...before, retry, after, readers: 2 }))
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

const observeWithIntegrity = f => ({
  ...observeProjections(f), integrity: inspectEventLog(f.p.log)
})
const cleanIntegrity = records => ({ status: 'clean', ok: true, records, findings: [] })
const corruptIntegrity = (records, code) => ({
  status: 'corrupt', ok: false, records, findings: [{ code, line: 4 }]
})
const activeBoth = ['A', 'B'].map(id => ({ id, harness: 'fixture' }))
function assertReleased(f) {
  const locks = readdirSync(f.dir).filter(name => /^state\.lock\.\d+$/.test(name))
  assert.equal(locks.length, 1)
  assert.equal(JSON.parse(readFileSync(join(f.dir, locks[0]), 'utf8')), 0)
  assert.ok(!readdirSync(f.dir).some(name => name.includes('.tmp-') || name.endsWith('.new')))
  assert.deepEqual(readFileSync(f.p.availability), f.lease)
}

both('characterize committed pointers with lost acknowledgement and same-operation retry', async (t, f) => {
  const before = await interrupt(f, 'after-pointers', {
    readView: observeWithIntegrity, expectedActive: activeBoth
  })
  assert.deepEqual(before.view, {
    seqs: [1, 2, 3, 4], snapshotSeq: 4, replay: running, snapshot: running,
    pointers: running, snapshotMatches: true, attempts: [1, 1], dispatches: [1, 1],
    integrity: cleanIntegrity(4)
  })
  assert.deepEqual(before.status.foreign, [])
  const committed = readFileSync(f.p.log)
  const saved = persisted(f)
  const retry = startNormally(f)
  assert.deepEqual(retry, { code: 0, signal: null, acknowledged: true })
  const after = observeWithIntegrity(f)
  if (f.identified) {
    t.diagnostic(JSON.stringify({ cut: 'after-pointers', ...before, retry, after, readers: 2 }))
    assert.deepEqual(after, before.view)
    assert.deepEqual(startNormally(f), retry)
    assert.deepEqual(persisted(f), saved)
    assertReleased(f)
    return
  }
  assert.deepEqual(after, {
    seqs: [1, 2, 3, 4, 5, 6], snapshotSeq: 6, replay: running, snapshot: running,
    pointers: running, snapshotMatches: true, attempts: [2, 2], dispatches: [2, 2],
    integrity: cleanIntegrity(6)
  })
  assert.deepEqual(readFileSync(f.p.log).subarray(0, committed.length), committed)
  assertReleased(f)
  t.diagnostic(JSON.stringify({ cut: 'after-pointers', ...before, retry, after, readers: 2 }))
})

both('contain a torn second append at the real coordinator retry boundary', async (t, f) => {
  const before = await interrupt(f, 'torn-second-append', { readView: observeWithIntegrity })
  assert.deepEqual(before.view, {
    seqs: [1, 2, 3], snapshotSeq: 2, replay: partial, snapshot: ready,
    pointers: ready, snapshotMatches: false, attempts: [1, 0], dispatches: [1, 0],
    integrity: corruptIntegrity(4, 'truncated_tail')
  })
  assert.deepEqual(before.status.foreign, [])
  const damaged = readFileSync(f.p.log)
  const tail = damaged.subarray(damaged.lastIndexOf(0x0a) + 1)
  assert.equal(tail.length, 20)
  assert.equal(tail.toString('utf8'), '{"seq":4,"at":"2026-')
  assert.throws(() => observe(f), /corrupt/, 'the ordinary observation guard must still refuse')
  const retry = retryRefused(f, /log integrity.*truncated_tail.*4/)
  const after = observeWithIntegrity(f)
  assert.deepEqual(after, before.view)
  assert.deepEqual(readFileSync(f.p.log), damaged)
  assert.throws(() => observe(f), /corrupt/)
  t.diagnostic(JSON.stringify({ cut: 'torn-second-append', ...before, retry, after,
    tornBytes: tail.length, damagedBytesPreserved: true, readers: 2 }))
})

both('ordinary partial write error is contained even after the lock is released (#220)', (t, f) => {
  const original = readFileSync(f.p.log)
  // Measure the real first record so the kernel still cuts 20 bytes into the second.
  const control = { ...setup(t), identified: f.identified }
  assert.ok(startNormally(control).acknowledged)
  const first = readFileSync(control.p.log, 'utf8').split('\n')[2] + '\n'
  const kernel = process.platform === 'linux' && spawnSync('prlimit', ['--version']).status === 0
  const injected = [
    "import fs from 'node:fs'",
    "import { syncBuiltinESMExports } from 'node:module'",
    "const [url, dir] = process.argv.slice(1)",
    "const append = fs.appendFileSync; let count = 0",
    "fs.appendFileSync = (p, data, ...rest) => {",
    "  if (p === dir + '/events.jsonl' && ++count === 2) {",
    "    append(p, Buffer.from(data).subarray(0, 20), ...rest)",
    "    throw Object.assign(new Error('EFBIG (injected write error)'), { code: 'EFBIG' })",
    "  } return append(p, data, ...rest)",
    "}",
    "syncBuiltinESMExports()",
    "const { changeTasks } = await import(url)",
    "changeTasks(dir, { action: 'start', ids: ['A', 'B'], harness: 'fixture' },",
    "  { token: process.env.TM_CRASH_TEST_LEASE, now: () => '2026-01-01T00:01:00Z' })"
  ].join('\n')
  const failed = kernel
    ? spawnSync('prlimit', ['--fsize=' + (original.length + Buffer.byteLength(first) + 20),
      '--', process.execPath, ...args(f, 'start')], options(f))
    : spawnSync(process.execPath, ['--input-type=module', '-e', adapt(f, injected), moduleURL, f.dir], options(f))
  assert.ifError(failed.error)
  assert.equal(failed.status, 1, failed.stdout + failed.stderr)
  assert.equal(failed.signal, null)
  assert.equal(failed.stdout, '')
  assert.match(failed.stderr, /EFBIG/)
  assertReleased(f)
  const damaged = readFileSync(f.p.log)
  assert.deepEqual(damaged.subarray(0, original.length), original)
  assert.equal(damaged.length, original.length + Buffer.byteLength(first) + 20)
  const before = observeWithIntegrity(f)
  assert.deepEqual(before, {
    seqs: [1, 2, 3], snapshotSeq: 2, replay: partial, snapshot: ready, pointers: ready,
    snapshotMatches: false, attempts: [1, 0], dispatches: [1, 0],
    integrity: corruptIntegrity(4, 'truncated_tail')
  })
  const retry = retryRefused(f, /log integrity.*truncated_tail.*4/)
  assert.deepEqual(observeWithIntegrity(f), before)
  assert.deepEqual(readFileSync(f.p.log), damaged)
  t.diagnostic(JSON.stringify({ method: kernel ? 'kernel RLIMIT_FSIZE' : 'injected partial write',
    error: 'EFBIG', exit: failed.status, signal: failed.signal, lockReleased: true,
    before, retry, damagedBytesPreserved: true }))
})

test('same-harness redispatch before pointers has no commit even with matching projections', async t => {
  const f = setup(t)
  startNormally(f)
  f.identified = true
  const before = await interrupt(f, 'before-pointers', { expectedActive: activeBoth })
  assert.deepEqual(before.view, {
    seqs: [1, 2, 3, 4, 5, 6], snapshotSeq: 6, replay: running, snapshot: running,
    pointers: running, snapshotMatches: true, attempts: [2, 2], dispatches: [2, 2]
  })
  retryRefused(f, /unknown.*commit|commit.*unknown/)
  assert.deepEqual(observe(f), before.view)
})
