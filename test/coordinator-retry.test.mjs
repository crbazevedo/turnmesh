import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { changeTasks, claimCoordinator, LeaseError, recordEvents, statePaths, withStateLock } from '../src/coordinator.mjs'
import { projectState, readEvents } from '../src/events.mjs'

const start = { action: 'start', ids: ['A', 'B'], harness: 'fixture', operationId: 'batch-1' }
const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const args = dir => [cli, 'coordinate', dir, 'start', 'A,B', 'fixture', '--operation-id', 'batch-1']
const bytes = p => ['log', 'snapshot', 'pointers', 'availability'].map(k =>
  existsSync(p[k]) ? readFileSync(p[k]) : null)
const json = path => JSON.parse(readFileSync(path))
const attempts = p => projectState(readEvents(p.log)).tasks.map(task => task.attempts)
function lock(dir) {
  const files = readdirSync(dir).filter(name => /^state\.lock\.\d+$/.test(name))
  assert.equal(files.length, 1)
  assert.equal(json(join(dir, files[0])), 0)
  return Number(files[0].split('.').at(-1))
}

function setup(t, legacy = false) {
  const dir = mkdtempSync(join(tmpdir(), 'tm-retry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const p = statePaths(dir)
  const { token } = claimCoordinator(dir, 'fixture')
  const change = (request = start, lease = token) => changeTasks(dir, request, { token: lease })
  if (!legacy) for (const id of start.ids) change({ action: 'add', item: { id } })
  const refuse = (pattern, request = start, lease = token) => {
    const before = bytes(p)
    assert.throws(() => change(request, lease), pattern)
    assert.deepEqual(bytes(p), before)
    lock(dir)
  }
  return { dir, p, token, change, refuse }
}

test('identity survives later state changes, conflict and legitimate same-harness dispatch', t => {
  const { dir, p, change, refuse } = setup(t)
  refuse(/task not found/, { ...start, ids: ['A', 'absent'] })
  const first = change()
  assert.deepEqual(first, { operationId: 'batch-1', replayed: false, tasks: json(p.pointers).items })
  const before = bytes(p)
  const previous = lock(dir)
  assert.deepEqual(change(), { ...first, replayed: true })
  assert.ok(lock(dir) > previous)
  assert.deepEqual(bytes(p), before)
  for (const patch of [{ ids: ['A'] }, { ids: ['B', 'A'] }, { harness: 'other' }]) {
    refuse(/conflict/, { ...start, ...patch })
  }
  assert.equal(change({ ...start, operationId: 'batch-2' }).replayed, false)
  change({ action: 'close', ids: ['A'], note: 'done' })
  change({ ...start, ids: ['B'], harness: 'other', operationId: 'batch-3' })
  refuse(/conflict/, { ...start, ids: ['B', 'A'], harness: 'other', operationId: 'batch-3' })
  const later = bytes(p)
  assert.deepEqual(change(), { operationId: 'batch-1', replayed: true, tasks: json(p.pointers).items })
  assert.deepEqual(bytes(p), later)
  assert.deepEqual(attempts(p), [2, 3])
  assert.deepEqual(readEvents(p.log).map(e => e.seq), [1, 2, 3, 4, 5, 6, 7, 8])
})

test('concurrent CLI starts and a retry after restart share one local commit', async t => {
  const { dir, p, token, change } = setup(t)
  const run = async () => {
    const { stdout } = await promisify(execFile)(process.execPath, args(dir),
      { env: { ...process.env, TM_LEASE: token }, timeout: 15000 })
    return JSON.parse(stdout)
  }
  const replies = await Promise.all(Array.from({ length: 5 }, run))
  assert.deepEqual(attempts(p), [1, 1])
  assert.deepEqual(replies.map(r => r.replayed).sort(), [false, true, true, true, true])
  const before = bytes(p)
  const ack = await run()
  assert.equal(ack.operationId, start.operationId)
  assert.equal(ack.replayed, true)
  assert.deepEqual(ack.tasks, start.ids.map(id => ({ id, status: 'em_curso', harness: 'fixture' })))
  assert.equal(change().replayed, true)
  assert.deepEqual(bytes(p), before)
})

test('invalid IDs, malformed requests and misplaced options never fall back to a legacy start', t => {
  const { dir, p, token, refuse } = setup(t)
  for (const operationId of [null, '', ' ', 123, false, {}, undefined]) {
    refuse(/operationId/, { ...start, operationId })
  }
  for (const ids of [['A', 'A'], ['A', ''], 'AB']) refuse(/task id/i, { ...start, ids })
  refuse(/operationId/, { ...start, action: 'ready' })
  const before = bytes(p)
  for (const tail of [['fixture', '--operation-id'], ['--operation-id', 'x'], ['fixture', '--operation-id=x'],
    ['fixture', '--operation-id', 'x', '--operation-id', 'y'], ['fixture', '--operation-id', ' ']]) {
    const result = spawnSync(process.execPath, [...args(dir).slice(0, 5), ...tail],
      { env: { ...process.env, TM_LEASE: token }, timeout: 10000, encoding: 'utf8' })
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.deepEqual(bytes(p), before)
  }
})

test('lease precedes replay and integrity even after rotation or lease loss', t => {
  const { dir, p, change, refuse } = setup(t)
  change()
  for (const token of [null, 'wrong']) refuse(LeaseError, start, token)
  const rotated = { current: 'successor', token: 'synthetic' }
  writeFileSync(p.availability, JSON.stringify({ coordinator: rotated }))
  refuse(LeaseError)
  const result = spawnSync(process.execPath, args(dir), { env: { ...process.env, TM_LEASE: '' }, timeout: 10000 })
  assert.equal(result.status, 3)
  assert.equal(result.stdout.length, 0)
  assert.equal(change(start, rotated.token).replayed, true)
  rmSync(p.availability)
  refuse(LeaseError, start, null)
  refuse(LeaseError)
  writeFileSync(p.availability, JSON.stringify({ coordinator: { current: 'successor' } }))
  refuse(LeaseError)
  writeFileSync(p.availability, JSON.stringify({ coordinator: rotated }))
  appendFileSync(p.log, '{"seq":')
  refuse(LeaseError)
  refuse(/log integrity/, start, rotated.token)
})

test('incomplete evidence holds even when task projections agree', t => {
  for (const damage of ['receipt', 'one tag', 'all tags', 'altered ID', 'snapshot', 'pointers']) {
    const { p, change, refuse } = setup(t)
    change()
    const doc = json(p.pointers)
    const log = readEvents(p.log)
    if (damage === 'receipt') delete doc.startDigestV1
    if (damage === 'one tag') delete log[2].startIntentV1
    if (damage === 'all tags') for (const e of log) delete e.startIntentV1
    if (damage === 'altered ID') log[3].startIntentV1 = 'another'
    if (damage === 'snapshot') rmSync(p.snapshot)
    if (damage === 'pointers') doc.items[0].status = 'pronta'
    writeFileSync(p.pointers, JSON.stringify(doc))
    writeFileSync(p.log, log.map(e => JSON.stringify(e)).join('\n') + '\n')
    const reason = /snapshot|pointers|unknown.*commit|commit.*unknown/
    refuse(reason)
    refuse(reason, { ...start, operationId: 'fresh' })
    refuse(reason, { action: 'ready', ids: ['A'] })
  }
})

test('legacy snapshot without lastSeq, unnumbered observations and gaps survive retry', t => {
  const { dir, p, change } = setup(t)
  appendFileSync(p.log, '{"type":"coordinator_handoff","to":"old"}\n')
  withStateLock(dir, () => recordEvents(dir, []))
  assert.equal(Object.hasOwn(json(p.snapshot), 'lastSeq'), false)
  appendFileSync(p.log, '{"seq":40,"type":"note"}\n{"type":"intake.deferred"}\n')
  const prefix = readFileSync(p.log)
  change()
  assert.deepEqual(readEvents(p.log).slice(-2).map(e => e.seq), [41, 42])
  assert.deepEqual(readFileSync(p.log).subarray(0, prefix.length), prefix)
  appendFileSync(p.log, '{"type":"coordinator_handoff","to":"new"}\n')
  const saved = bytes(p)
  assert.equal(change().replayed, true)
  assert.deepEqual(bytes(p), saved)
  change({ action: 'ready', ids: ['A'] })
})

test('pointer-only tasks acquire a single history and preserve foreign metadata', t => {
  const { p, change } = setup(t, true)
  const foreign = { id: 'X', status: 'em_curso', custom: true }
  writeFileSync(p.pointers, JSON.stringify({ items: [{ id: 'A' }, foreign, { id: 'B' }] }))
  change()
  const events = readEvents(p.log)
  assert.deepEqual(events.map(e => e.startIntentV1), Array(4).fill(start.operationId))
  assert.equal(change().replayed, true)
  assert.deepEqual(attempts(p), [1, 1])
  assert.deepEqual(json(p.pointers).items[1], foreign)
})

test('invalid lease bytes refuse both a retry and a fresh intent before log inspection', t => {
  const { p, change, refuse } = setup(t)
  change()
  const broken = readFileSync(p.availability)
  const offset = broken.indexOf('fixture')
  assert.ok(offset >= 0)
  broken[offset] = 0xff // forgiving UTF-8 decoding would still yield valid JSON and the right token
  writeFileSync(p.availability, broken)
  refuse(LeaseError)
  refuse(LeaseError, { ...start, operationId: 'next' })
  appendFileSync(p.log, '{')
  refuse(LeaseError)
})

test('an inherited operationId still selects replay after the harness is disabled', t => {
  const { p, change, refuse } = setup(t)
  change()
  const available = json(p.availability)
  available.harnesses = { fixture: { enabled: false } }
  writeFileSync(p.availability, JSON.stringify(available))
  const before = bytes(p)
  assert.equal(change(Object.create(start)).replayed, true)
  assert.deepEqual(bytes(p), before)
  refuse(/disabled/, { ...start, operationId: 'next' })
})
