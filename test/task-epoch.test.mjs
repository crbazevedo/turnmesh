import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as api from '../src/coordinator.mjs'
import { readEvents, projectState } from '../src/events.mjs'

const oid = ch => ch.repeat(40)
const A = { taskId: 'T', operationId: 'I', epoch: 1, harness: 'fixture', slot: '1',
  artifact: 'old', digest: 'd'.repeat(64), base: oid('a'), target: 'refs/heads/delivery' }
const B = { ...A, epoch: 2, slot: '2', artifact: 'new' }
const result = { commit: oid('c'), evidence: 'proof-B' }
const stopped = { disposition: 'stopped', proof: 'observer/exit/1' }
const json = file => JSON.parse(readFileSync(file))
const execute = promisify(execFile)

function fixture(t) {
  assert.equal(typeof api.manageAttempt, 'function', 'managed acceptance API')
  const dir = mkdtempSync(join(tmpdir(), 'tm-epoch-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const p = api.statePaths(dir)
  const { token } = api.claimCoordinator(dir, 'test')
  const legacy = change => api.changeTasks(dir, change, { token })
  for (const id of ['T', 'U']) legacy({ action: 'add', item: { id } })
  const run = (action, binding, facts, options) => api.manageAttempt(dir, {
    token, resolve: () => ({ action, binding, verified: true, ...facts }), ...options
  })
  const events = () => readEvents(p.log)
  const task = () => json(p.pointers).items[0]
  const bytes = () => [p.log, p.pointers, p.snapshot, p.availability].map(f => readFileSync(f))
  return { dir, p, token, legacy, run, events, task, bytes }
}

test('identity, fresh authority, legacy bypass and lost dispatch acknowledgement', t => {
  const { run, legacy, bytes, p } = fixture(t)
  for (const options of [{ token: 'wrong' }, { resolve: () => null }, { resolve: async () => ({}) }])
    assert.throws(() => run('dispatch', A, {}, options))
  assert.throws(() => run('dispatch', A, { verified: false }))
  assert.throws(() => run('dispatch', B))
  assert.equal(run('dispatch', A).status, 'dispatched')
  const before = bytes()
  assert.equal(run('dispatch', A).status, 'replayed')
  assert.throws(() => run('dispatch', { ...A, slot: 'other' }))
  assert.throws(() => run('dispatch', { ...B, digest: 'b'.repeat(64) }))
  for (const action of ['add', 'start', 'close', 'ready', 'block', 'wait'])
    assert.throws(() => legacy({ action, item: { id: 'T' }, ids: ['T'], note: 'x', harness: 'x' }))
  assert.throws(() => run('accept', A, { ...result, verified: false }))
  assert.throws(() => run('accept', B, result))
  assert.deepEqual(bytes(), before)
  writeFileSync(p.availability, '{}')
  assert.throws(() => run('accept', A, result))
})

test('unconfirmed stop holds capacity even after a late result, across tasks', t => {
  const { run, task, events, dir } = fixture(t)
  const other = { ...A, taskId: 'U', operationId: 'J', artifact: 'other' }
  writeFileSync(join(dir, A.artifact), 'recover me')
  run('dispatch', A)
  run('cancel', A)
  assert.equal(run('accept', A, result).status, 'quarantined')
  assert.equal(task().status, 'bloqueada')
  assert.throws(() => run('dispatch', other))
  assert.throws(() => run('release', A, { disposition: 'requested', proof: 'signal' }))
  assert.throws(() => run('release', A, { ...stopped, verified: false }))
  run('release', A, stopped)
  run('dispatch', other)
  assert.throws(() => run('dispatch', { ...B, artifact: A.artifact }))
  run('dispatch', B)
  assert.throws(() => run('release', B, stopped))
  assert.equal(readFileSync(join(dir, A.artifact), 'utf8'), 'recover me')
  const q = events().find(e => e.type === 'attempt_quarantined')
  assert.deepEqual(q.attemptV1, A)
  assert.equal(q.commit, result.commit)
})

test('old success with forged labels cannot complete or publish, current Git CAS can', t => {
  const { dir, run, task, events } = fixture(t)
  const git = (...args) => execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=test@local',
    '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, LC_ALL: 'C' } }).trim()
  git('init', '-qb', 'main')
  git('commit', '--allow-empty', '-qm', 'base')
  const base = git('rev-parse', 'HEAD')
  git('branch', 'delivery')
  git('commit', '--allow-empty', '-qm', 'candidate')
  const good = { ...result, commit: git('rev-parse', 'HEAD') }
  const a = { ...A, base }, b = { ...B, base }
  const old = { commit: oid('e'), evidence: 'proof-A', worker: { binding: b, ...good, verified: true } }
  const calls = []
  const publisher = { compareAndSwap(binding, commit) {
    calls.push(binding)
    git('update-ref', binding.target, commit, binding.base)
    return true
  } }
  run('dispatch', a)
  run('dispatch', b)
  assert.equal(run('accept', a, old).status, 'quarantined')
  assert.throws(() => run('publish', a, old, publisher))
  assert.equal(task().status, 'em_curso')
  assert.equal(task().evidence, undefined)
  assert.equal(run('accept', b, good).status, 'accepted')
  for (const stale of [a, b]) assert.equal(run('accept', stale, old).status, 'quarantined')
  assert.throws(() => run('publish', a, good, publisher))
  assert.throws(() => run('publish', b, old, publisher))
  assert.throws(() => run('publish', b, { ...good, verified: false }, publisher))
  assert.deepEqual(calls, [])
  assert.equal(git('rev-parse', A.target), base)
  git('commit', '--allow-empty', '-qm', 'other writer')
  const drift = git('rev-parse', 'HEAD')
  git('update-ref', b.target, drift, base)
  assert.throws(() => run('publish', b, good, publisher), /cannot lock ref|expected/)
  assert.equal(git('rev-parse', b.target), drift)
  assert.equal(events().some(e => e.type === 'attempt_published'), false)
  // Restore the fixture only, after independently observing the failed CAS.
  git('update-ref', b.target, base, drift)
  assert.equal(run('publish', b, good, publisher).status, 'published')
  assert.throws(() => run('publish', b, good, publisher))
  assert.deepEqual(calls, [b, b])
  assert.equal(git('rev-parse', A.target), good.commit)
  assert.equal(task().evidence, good.evidence)
  assert.equal(events().filter(e => e.type === 'task_completed').length, 1)
})

test('independent processes race old and current results, then restart', async t => {
  const { dir, token, run, events, task } = fixture(t)
  const module = new URL('../src/coordinator.mjs', import.meta.url).href
  const worker = async (binding, commit) => {
    const input = { action: 'accept', binding, commit, verified: true, evidence: binding.artifact }
    const source = 'import {manageAttempt} from ' + JSON.stringify(module) +
      ';console.log(manageAttempt(process.argv[1],{token:process.env.LEASE,resolve:()=>JSON.parse(process.argv[2])}).status)'
    const { stdout } = await execute(process.execPath, ['--input-type=module', '-e', source, dir, JSON.stringify(input)],
      { env: { ...process.env, LEASE: token }, timeout: 15000 })
    return stdout.trim()
  }
  run('dispatch', A)
  run('dispatch', B)
  const out = await Promise.all([worker(A, oid('b')), worker(B, oid('c')), worker(B, oid('c'))])
  assert.equal(out[0], 'quarantined')
  assert.deepEqual(out.slice(1).sort(), ['accepted', 'quarantined'])
  assert.equal(await worker(A, oid('e')), 'quarantined')
  assert.equal(task().evidence, 'new')
  assert.equal(projectState(events()).tasks[0].evidence, 'new')
  assert.equal(events().filter(e => e.type === 'task_completed').length, 1)
  assert.throws(() => run('dispatch', { ...B, epoch: 3, artifact: 'later', slot: '3' }))
})

test('retired intents, superseded reservations and ambiguous publication', t => {
  const { run, task } = fixture(t)
  const next = { ...B, operationId: 'next' }
  run('dispatch', A)
  run('dispatch', next)
  assert.equal(run('dispatch', A).status, 'replayed')
  const third = { ...A, slot: '3', artifact: 'other', epoch: 3 }
  assert.throws(() => run('dispatch', third))
  assert.throws(() => run('dispatch', { ...third, slot: '1', operationId: 'later' }))
  run('release', A, { disposition: 'isolated', proof: 'writers contained and capacity reclaimed' })
  assert.throws(() => run('accept', { ...next, operationId: 'I' }, result))
  assert.throws(() => run('accept', next, { ...result, commit: 'HEAD' }))
  run('accept', next, result)
  assert.equal(task().status, 'concluida')
  assert.throws(() => run('publish', next, result, { compareAndSwap: () => false }))
  assert.throws(() => run('publish', next, result, { compareAndSwap: () => null }))
  run('release', next, stopped)
  assert.equal(run('publish', next, result, { compareAndSwap: () => true }).status, 'published')
})

test('a missing pointer commit cannot free a held resource or permit legacy writes', t => {
  const { run, p, legacy, bytes } = fixture(t)
  run('dispatch', A)
  run('cancel', A)
  const prior = readFileSync(p.pointers)
  run('release', A, stopped)
  writeFileSync(p.pointers, prior)
  const damaged = bytes()
  assert.throws(() => run('dispatch', B))
  assert.throws(() => legacy({ action: 'ready', ids: ['U'] }))
  assert.deepEqual(bytes(), damaged)
})

test('untracked redispatch, old lease and a changed coordinator during resolution refuse', t => {
  const { dir, p, run, token, bytes } = fixture(t)
  run('dispatch', A)
  const rotate = () => writeFileSync(p.availability, JSON.stringify({ coordinator: { current: 'next', token: 'fresh' } }))
  assert.throws(() => run('accept', A, {}, { resolve: () => {
    rotate()
    return { verified: true, binding: A, action: 'accept', ...result }
  } }), api.LeaseError)
  assert.throws(() => run('accept', A, result, { token }), api.LeaseError)
  const options = { token: 'fresh' }
  run('dispatch', B, {}, options)
  assert.equal(run('accept', A, result, options).status, 'quarantined')
  api.withStateLock(dir, () => api.recordEvents(dir, [{ type: 'task_dispatched', taskId: 'T', harness: B.harness }]))
  const before = bytes()
  assert.throws(() => run('accept', B, result, options))
  assert.deepEqual(bytes(), before)
})

test('fresh enrollment rejects recycled legacy evidence and preserves unrelated identified calls', t => {
  const { legacy, run } = fixture(t)
  legacy({ action: 'close', ids: ['T'], note: 'prior' })
  legacy({ action: 'ready', ids: ['T'] })
  assert.throws(() => run('dispatch', A))
  const start = { action: 'start', ids: ['T'], harness: 'fixture', operationId: 'old' }
  legacy(start)
  run('dispatch', { ...A, taskId: 'U' })
  assert.equal(legacy(start).replayed, true)
  assert.throws(() => legacy({ action: 'close', ids: ['T', 'U'], note: 'no' }))
})
