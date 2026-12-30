import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { recordDiscovery } from '../src/discovery.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { manageAttempt, confirmPublication, claimCoordinator, currentLease, changeTasks, statePaths, coordinatorStatus, LeaseError } from '../src/coordinator.mjs'
import { writeJsonAtomic } from '../src/atomic.mjs'
import { autoHandoffSteps } from '../src/handoff.mjs'
import { stageCustody, activateCustody } from '../src/recovery-custody.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tm-custody-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const first = claimCoordinator(dir, 'alpha')
  const write = token => changeTasks(dir, { action: 'add', item: { id: 'T' } }, { token })
  const opts = { expected: currentLease(dir), to: 'beta', manifest: 'a'.repeat(64),
    owner: { pid: 1, start: 'fixture', instance: 'b' }, authorize: () => true }
  const stage = fields => stageCustody(dir, { ...opts, ...fields })
  const commit = (handle, fields) => activateCustody(dir, { handle, ack: handle.offer, validate: () => true, ...fields })
  const raw = () => readFileSync(statePaths(dir).availability, 'utf8')
  return { dir, first, write, stage, commit, raw, opts }
}

test('public acknowledgement cannot act, only a fresh accepted grant can write', t => {
  const { dir, first, stage, write, commit } = fixture(t)
  const h = stage()
  const fence = currentLease(dir).token
  for (const token of [first.token, h.offer.handoffId, null, fence]) assert.throws(() => write(token), LeaseError)
  for (const act of [manageAttempt, confirmPublication])
    assert.throws(() => act(dir, { token: fence, resolve: () => assert.fail() }), LeaseError)
  const grant = commit(h)
  assert.equal(currentLease(dir).current, 'beta')
  for (const token of [first.token, h.offer.handoffId, fence]) assert.throws(() => write(token), LeaseError)
  const reported = JSON.stringify([h.offer, coordinatorStatus(dir)])
  for (const token of [first.token, grant.token, fence]) assert(!reported.includes(token))
  write(grant.token)
  assert.throws(() => commit(h))
})

test('reissue preserves task facts and rejects an old ACK and delayed activation', t => {
  const { dir, stage, commit, raw, write } = fixture(t)
  const old = stage()
  const next = stage({ expected: currentLease(dir), to: 'gamma', owner: { pid: 2, start: 's', instance: 'c' } })
  assert.equal(old.offer.lastSeq, next.offer.lastSeq)
  assert.deepEqual(old.offer.openTasks, next.offer.openTasks)
  assert.notEqual(old.offer.handoffId, next.offer.handoffId)
  const before = raw()
  assert.throws(() => commit(old))
  assert.throws(() => commit(next, { ack: old.offer }))
  assert.equal(raw(), before)
  const current = commit(next)
  const after = raw()
  assert.throws(() => stage({ expected: current }), LeaseError) // A → B → retired A
  assert.equal(raw(), after)
  assert.throws(() => commit(old))
  write(current.token)
})

test('denied or unproven prior loss cannot change the current grant', t => {
  const { stage, raw, first, write } = fixture(t)
  const before = raw()
  for (const authorize of [undefined, () => false, () => Promise.resolve(true)]) assert.throws(() => stage({ authorize }))
  assert.throws(() => stage({ expected: {} }))
  assert.equal(raw(), before)
  write(first.token)
})

test('metadata drift at constant sequence prevents activation and silent reissue', t => {
  const { dir, stage, commit, raw } = fixture(t)
  const h = stage()
  writeJsonAtomic(statePaths(dir).pointers, { items: [{ id: 'external', status: 'pronta' }] })
  const before = raw()
  assert.throws(() => commit(h))
  assert.throws(() => stage({ expected: currentLease(dir) }))
  assert.equal(raw(), before)
})

test('failed validation, mutated public facts and foreign manifest leave custody recoverable', t => {
  const { dir, stage, commit, raw } = fixture(t)
  const h = stage(), before = raw()
  assert.throws(() => commit(h, { validate: () => false }))
  assert.throws(() => commit(h, { ack: { ...h.offer, lastSeq: 99 } }))
  assert.throws(() => stage({ expected: currentLease(dir), manifest: 'b'.repeat(64) }))
  assert.equal(raw(), before)
  assert(commit(h).token)
})

test('pending custody has no heartbeat, discovery writer or competing watch', t => {
  const { dir, stage, raw, commit } = fixture(t)
  const handle = stage()
  const before = raw()
  const token = currentLease(dir).token
  const cli = cmd => spawnSync(process.execPath,
    [fileURLToPath(new URL('../src/cli.mjs', import.meta.url)), cmd, dir],
    { encoding: 'utf8', env: { ...process.env, TM_LEASE: token } })
  const beat = cli('heartbeat')
  assert.equal(beat.status, 3)
  assert.throws(() => recordDiscovery(dir, {}, { stories: [], token }), LeaseError)
  const status = coordinatorStatus(dir)
  assert.equal(status.recoveryPending, true)
  const watch = JSON.parse(cli('handoff-watch').stdout)
  assert.equal(watch.status, 'recovery_pending')
  assert.equal(watch.to, null)
  assert(!JSON.stringify([beat.stdout, beat.stderr, watch, status]).includes(token))
  assert.equal(raw(), before)
  commit(handle)
  assert.equal(coordinatorStatus(dir).recoveryPending, undefined)
})

test('a change to candidate availability invalidates the pending offer at equal sequence', t => {
  const { dir, stage, commit, raw } = fixture(t)
  const h = stage()
  const doc = JSON.parse(raw())
  doc.harnesses = { beta: { enabled: false } }
  writeJsonAtomic(statePaths(dir).availability, doc)
  const before = raw()
  assert.throws(() => commit(h), LeaseError)
  assert.throws(() => stage({ expected: currentLease(dir), to: 'gamma',
    owner: { pid: 2, start: 's', instance: 'c' } }), LeaseError)
  assert.equal(raw(), before)
})

test('a disabled or unavailable candidate cannot enter custody', t => {
  const { dir, stage, raw } = fixture(t)
  for (const limits of [{ enabled: false }, { available: false }]) {
    writeJsonAtomic(statePaths(dir).availability, { ...JSON.parse(raw()), harnesses: { beta: limits } })
    const before = raw()
    assert.throws(() => stage(), LeaseError)
    assert.equal(raw(), before)
  }
})

test('C1 preserve session identity even during delivery or on a partial record', t => {
  const { dir, raw, stage } = fixture(t)
  const path = statePaths(dir).availability
  const grant = currentLease(dir)
  for (const extra of [{ grantVersion: 2, deliveryPending: true }, { sessionId: 's' }, { grantId: 'id' }]) {
    writeJsonAtomic(path, { coordinator: { ...grant, ...extra } })
    const before = raw()
    assert.throws(() => stage({ expected: currentLease(dir) }), LeaseError)
    assert.equal(raw(), before)
  }
})

for (const phase of ['authorize', 'validate']) test('C2 refuse drift during ' + phase, t => {
  const { dir, raw, stage, commit } = fixture(t)
  const handle = phase === 'validate' && stage()
  const changed = { ...JSON.parse(raw()), harnesses: { beta: { enabled: false } } }
  const mutate = () => { writeJsonAtomic(statePaths(dir).availability, changed); return true }
  assert.throws(() => handle ? commit(handle, { validate: mutate }) : stage({ authorize: mutate }), LeaseError)
  assert.deepEqual(JSON.parse(raw()), changed)
})

test('C1 custody is a grant state, never a reserved session name', t => {
  const { dir } = fixture(t)
  const path = join(dir, 'fresh')
  const { token } = claimCoordinator(path, 'custodia', { sessionId: 's' })
  changeTasks(path, { action: 'add', item: { id: 'T' } }, { token })
})

test('C2 even a current/token-only drill must not switch away a recovery origin', async t => {
  const { stage, commit } = fixture(t)
  const { current, token } = commit(stage())
  let staged = false
  const steps = autoHandoffSteps({ id: 'x', from: current, to: 'other', deps: {
    legacyUnverified: true, readLease: () => ({ current, token }), now: Date.now,
    readState: () => ({}), openSession: () => ({ sessionId: 's' }),
    stageToken() { staged = true; return false }, moveLease() {}, adoptToken() {} } })
  await steps.prepare()
  await steps.start()
  await assert.rejects(steps.switch())
  assert.equal(staged, false)
})
