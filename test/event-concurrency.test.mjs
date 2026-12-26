import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, readdirSync, existsSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { inspectEventLog, readEvents, projectState } from '../src/events.mjs'

const worker = readFileSync(new URL('./fixtures/event-concurrency-worker.txt', import.meta.url), 'utf8')
const eventsURL = new URL('../src/events.mjs', import.meta.url).href
const coordinatorURL = new URL('../src/coordinator.mjs', import.meta.url).href
const at = '2026-01-01T00:00:00Z'
const range = n => Array.from({ length: n }, (_, i) => i + 1)
const modes = ['raw', 'locked']
const writerEvent = (id, i, seed) => ({ at, type: 'task_added',
  task: { id: 'w-' + id + '-' + i, title: seed + '-' + id + '-' + i } })
const byId = (a, b) => a.task.id.localeCompare(b.task.id)
function fixture(t, n, seed) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tm-concurrency-')))
  const log = join(dir, 'events.jsonl'), snapshot = join(dir, 'snapshot.json')
  const children = []
  t.after(async () => {
    try {
      for (const { child } of children) {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      }
      await Promise.all(children.map(c => c.done))
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  let x = seed
  const seeded = range(n).map(seq => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0
    return { seq, at, type: 'task_added', task: { id: 's-' + seq, title: String(x) } }
  })
  const prefix = seeded.map(record => JSON.stringify(record) + '\n').join('')
  writeFileSync(log, prefix)
  return { dir, log, snapshot, prefix, seeded, n, seed, children }
}
function launch(f, mode, id, cut = 'none', count = 1) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', worker, f.dir, mode, cut,
    id, String(count), String(f.seed), eventsURL, coordinatorURL], {
    cwd: f.dir, env: { PATH: process.env.PATH || '/usr/bin:/bin', TMPDIR: tmpdir() },
    stdio: ['ignore', 'pipe', 'pipe'], timeout: 35000, killSignal: 'SIGKILL'
  })
  let stdout = '', stderr = '', exit = null, error = null
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  child.once('error', e => { error = e })
  const done = new Promise(resolve => child.once('close', (code, signal) => {
    exit = { code, signal, error }
    resolve(exit)
  }))
  const wait = async name => {
    const deadline = Date.now() + 20000
    while (!stdout.split('\n').slice(0, -1).includes(name)) {
      assert.ok(!exit, 'child exited before ' + name + ': ' + stderr + stdout)
      assert.ok(Date.now() < deadline, 'missing marker ' + name + ' from ' + id)
      await delay(5)
    }
  }
  const release = name => writeFileSync(join(f.dir, 'gate-' + name + '-' + id), '', { flag: 'wx' })
  const ack = async () => {
    assert.deepEqual(await done, { code: 0, signal: null, error: null }, stderr)
    assert.equal(stderr, '')
    const lines = stdout.trimEnd().split('\n')
    const expected = ['READY', ...(cut === 'before' ? ['BEFORE'] : cut === 'observe' ? ['CONTENDED'] : [])]
    assert.deepEqual(lines.slice(0, -1), expected)
    assert.ok(lines.at(-1).startsWith('ACK '))
    const result = JSON.parse(lines.at(-1).slice(4))
    assert.equal(result.records.length, count)
    assert.equal(result.metrics.length, count)
    result.records.forEach(({ seq, ...event }, i) => {
      assert.ok(Number.isSafeInteger(seq) && seq > 0)
      assert.deepEqual(event, writerEvent(id, i, f.seed))
    })
    return result
  }
  const killed = async () => {
    assert.equal(child.kill('SIGKILL'), true)
    assert.deepEqual(await done, { code: null, signal: 'SIGKILL', error: null })
    assert.equal(stdout, 'READY\nTORN\n')
    assert.equal(stderr, '')
  }
  const handle = { child, done, wait, release, ack, killed }
  f.children.push(handle)
  return handle
}
async function begin(f, mode, id, cut = 'none', count = 1) {
  const w = launch(f, mode, id, cut, count)
  await w.wait('READY')
  w.release('READY')
  return w
}
function disposable(f) {
  for (const name of readdirSync(f.dir)) {
    assert.match(name, /^(events\.jsonl|snapshot\.json|state\.lock\.\d+|gate-[A-Z]+-[a-z0-9]+)$/)
  }
  assert.equal(existsSync(join(f.dir, 'pointers.json')), false)
  assert.equal(existsSync(join(f.dir, 'last-availability.json')), false)
}
function replayCheck(f, records, seqs, mode) {
  const events = readEvents(f.log)
  assert.deepEqual(events.map(e => e.seq), seqs)
  assert.deepEqual([...events].sort(byId), [...records].sort(byId))
  const state = projectState(events)
  assert.equal(state.lastSeq, seqs.at(-1) ?? 0)
  assert.deepEqual(state.tasks.map(t => [t.id, t.title, t.status, t.attempts]).sort(),
    records.map(e => [e.task.id, e.task.title, 'pronta', 0]).sort())
  assert.deepEqual(projectState(readEvents(f.log, { upToSeq: f.n })), projectState(f.seeded))
  assert.deepEqual(projectState(readEvents(f.log, { upToSeq: state.lastSeq })), state)
  if (mode === 'locked') {
    assert.deepEqual(JSON.parse(readFileSync(f.snapshot, 'utf8')), state)
    const locks = readdirSync(f.dir).filter(name => /^state\.lock\.\d+$/.test(name))
    assert.equal(locks.length, 1)
    assert.equal(JSON.parse(readFileSync(join(f.dir, locks[0]), 'utf8')), 0)
  } else assert.equal(existsSync(f.snapshot), false)
  disposable(f)
}
function completeCheck(f, receipts, seqs, mode, findings = []) {
  const bytes = readFileSync(f.log, 'utf8')
  assert.ok(bytes.startsWith(f.prefix) && bytes.endsWith('\n'))
  const parsed = bytes.slice(0, -1).split('\n').map(line => JSON.parse(line))
  const records = [...f.seeded, ...receipts.flatMap(r => r.records)]
  assert.equal(parsed.length, records.length)
  assert.deepEqual(parsed, readEvents(f.log))
  assert.equal(new Set(parsed.map(e => e.seq)).size, new Set(seqs).size)
  assert.deepEqual(inspectEventLog(f.log), { status: findings.length ? 'corrupt' : 'clean',
    ok: !findings.length, records: records.length, findings })
  replayCheck(f, records, seqs, mode)
}

test('TMR-188 single writer and increasing histories: actual read and append counts', async t => {
  for (const seed of [17, 29]) for (const n of [0, 64, 1024]) for (const mode of modes) {
    await t.test(mode + ' seed=' + seed + ' history=' + n, async st => {
      const f = fixture(st, n, seed)
      const r = await (await begin(f, mode, 'single', 'none', 4)).ack()
      completeCheck(f, [r], range(n + 4), mode)
      let bytes = Buffer.byteLength(f.prefix)
      const initialBytes = bytes
      const expected = r.records.map(record => {
        const w = Buffer.byteLength(JSON.stringify(record) + '\n')
        const m = { reads: mode === 'raw' ? 2 : 3,
          readBytes: 2 * bytes + (mode === 'locked' ? bytes + w : 0), appends: 1, appendBytes: w }
        bytes += w
        return m
      })
      assert.deepEqual(r.metrics, expected)
      const totals = Object.fromEntries(Object.keys(expected[0]).map(k => [k, r.metrics.reduce((sum, m) => sum + m[k], 0)]))
      st.diagnostic(JSON.stringify({ mode, seed, n, initialBytes, ...totals, platform: process.platform, node: process.version }))
    })
  }
})

test('TMR-188 synchronized competing raw writers reuse sequence; protected writers serialize', async t => {
  for (const [n, seed] of [[0, 17], [64, 29], [1024, 17]]) for (const mode of modes) {
    await t.test(mode + ' seed=' + seed + ' history=' + n, async st => {
      const f = fixture(st, n, seed)
      const workers = ['a', 'b', 'c'].map((id, i) => launch(f, mode, id, mode === 'raw' || i === 0 ? 'before' : 'observe'))
      await Promise.all(workers.map(w => w.wait('READY')))
      if (mode === 'raw') {
        workers.forEach(w => w.release('READY'))
        await Promise.all(workers.map(w => w.wait('BEFORE')))
      } else {
        workers[0].release('READY')
        await workers[0].wait('BEFORE')
        workers.slice(1).forEach(w => w.release('READY'))
        await Promise.all(workers.slice(1).map(w => w.wait('CONTENDED')))
      }
      assert.equal(readFileSync(f.log, 'utf8'), f.prefix)
      workers.filter((_, i) => mode === 'raw' || i === 0).forEach(w => w.release('BEFORE'))
      const receipts = await Promise.all(workers.map(w => w.ack()))
      const seqs = mode === 'raw' ? [...range(n), n + 1, n + 1, n + 1] : range(n + 3)
      const findings = mode === 'raw' ? [n + 2, n + 3].map(line =>
        ({ code: 'duplicate_sequence', line, seq: n + 1, firstLine: n + 1 })) : []
      completeCheck(f, receipts, seqs, mode, findings)
      st.diagnostic(JSON.stringify({ mode, seed, n, appended: 3, seqs: seqs.slice(n),
        distinct: new Set(seqs).size, findings, replayLastSeq: readEvents(f.log).at(-1).seq }))
    })
  }
})

test('TMR-188 killed real append: damaged bytes survive a fresh writer in each mode', async t => {
  for (const mode of modes) await t.test(mode, async st => {
    const f = fixture(st, 1, 29)
    const w = await begin(f, mode, 'dead', 'torn')
    await w.wait('TORN')
    const torn = JSON.stringify({ seq: 2, ...writerEvent('dead', 0, f.seed) }).slice(0, 20)
    const cutBytes = f.prefix + torn
    assert.equal(readFileSync(f.log, 'utf8'), cutBytes)
    assert.deepEqual(inspectEventLog(f.log), { status: 'corrupt', ok: false, records: 2,
      findings: [{ code: 'truncated_tail', line: 2 }] })
    assert.deepEqual(readEvents(f.log), f.seeded)
    assert.equal(existsSync(f.snapshot), false)
    await w.killed()
    assert.equal(readFileSync(f.log, 'utf8'), cutBytes)
    const r = await (await begin(f, mode, 'retry')).ack()
    assert.equal(readFileSync(f.log, 'utf8'), cutBytes + '\n' + JSON.stringify(r.records[0]) + '\n')
    assert.deepEqual(inspectEventLog(f.log), { status: 'corrupt', ok: false, records: 3,
      findings: [{ code: 'malformed_json', line: 2 }] })
    replayCheck(f, [...f.seeded, ...r.records], [1, 3], mode)
    st.diagnostic(JSON.stringify({ mode, killed: 'SIGKILL', acknowledged: false, retrySeq: r.records[0].seq,
      before: 'truncated_tail', after: 'malformed_json', replaySeqs: [1, 3] }))
  })
})
