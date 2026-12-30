import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeJsonAtomic } from '../src/atomic.mjs'
import * as core from '../src/coordinator.mjs'
import { localAuthority, resumeDelivery } from '../src/local-authority.mjs'

const binding = { taskId: 'T', operationId: 'publish', epoch: 1, harness: 'fixture', slot: 'only',
  artifact: 'result', base: 'a'.repeat(40), target: 'refs/heads/T', digest: 'd'.repeat(64) }
const request = action => ({ action, binding, verified: true, commit: 'b'.repeat(40), evidence: 'ok',
  disposition: 'stopped', proof: 'exit' })

function fixture(t, legacy = false) {
  const dir = mkdtempSync(join(tmpdir(), 'tm-activation-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const p = core.statePaths(dir)
  const locked = fn => core.withStateLock(dir, fn)
  const { token } = core.claimCoordinator(dir, 'A', legacy ? {} : { sessionId: 'a1' })
  core.changeTasks(dir, { action: 'add', item: { id: 'T' } }, { token })
  const run = (action, options) => core.manageAttempt(dir, { token, resolve: () => request(action), ...options })
  run('dispatch')
  run('accept')
  const ids = ['T']
  const { checkpoint } = locked(() => core.beginPublisherBatch(dir, ids))
  const progress = () => locked(() => core.publisherProgress(dir, ids, checkpoint))
  const bytes = () => [p.log, p.snapshot, p.pointers, p.availability].map(path =>
    createHash('sha256').update(readFileSync(path)).digest('hex'))
  const inject = (coordinator, harnesses) => writeJsonAtomic(p.availability, { coordinator, harnesses })
  const install = (...args) => locked(() => inject(...args))
  const confirm = options => core.confirmPublication(dir, { ids, checkpoint, ...options })
  return { dir, token, run, bytes, progress, inject, install, confirm, grant: core.currentLease(dir) }
}

function transfer({ dir, token }) {
  const move = localAuthority(dir, { token, sessionId: 'a1', deliver: () => false })
    .prepare({ id: 'move', from: 'A', to: 'B' })
  assert.equal(move.moveLease(move.offer, 'b1'), 'committed')
  return core.currentLease(dir)
}

for (const deliveryPending of [undefined, null]) {
  test('C1 damaged transfer cannot publish with delivery flag ' + deliveryPending, async t => {
    const f = fixture(t)
    const pending = transfer(f)
    f.install({ ...pending, deliveryPending })
    const before = f.bytes()
    let calls = 0
    const effect = () => { calls++; return true }
    assert.equal(await resumeDelivery(f.dir, effect), 'refused')
    assert.throws(() => f.run('publish', { token: pending.token, compareAndSwap: effect }), core.LeaseError)
    assert.equal(calls, 0)
    assert.deepEqual(f.bytes(), before)
  })
}

test('C1 grant matrix refuses all managed entries before resolution or mutation', t => {
  const f = fixture(t)
  const g = f.grant
  function refuse(grant, harnesses) {
    f.install(grant, harnesses)
    const before = f.bytes()
    let calls = 0
    const effect = () => { calls++; return true }
    for (const action of ['publish', 'dispatch', 'accept', 'cancel', 'release', 'confirmPublication']) {
      const options = { token: grant.token, resolve() { calls++; return request(action) },
        readReceipt: effect, compareAndSwap: effect }
      assert.throws(() => action === 'confirmPublication' ? f.confirm(options) : f.run(action, options), core.LeaseError, action)
    }
    assert.equal(calls, 0)
    assert.deepEqual(f.bytes(), before)
  }
  for (const field of ['sessionId', 'grantId', 'grantVersion', 'deliveryPending']) {
    refuse({ ...g, [field]: undefined })
    refuse({ current: g.current, token: g.token, [field]: g[field] })
  }
  for (const patch of [{ grantVersion: 1 }, { grantId: g.token }, { grantId: 'bad' }, { token: 'bad' },
    { current: ' ' }, { sessionId: '' }, { pendingRecovery: null }, { recoveryOrigin: {} }, { extra: true },
    ...[true, null, 0, '', 'false'].map(deliveryPending => ({ deliveryPending }))]) refuse({ ...g, ...patch })
  for (const A of [{ enabled: false }, { available: false }, { sessionId: 'wrong' }, null]) refuse(g, { A })
})

test('C1 mixed delivery cannot disclose the recipient credential', async t => {
  const f = fixture(t)
  f.install({ ...transfer(f), custodySeal: null })
  const before = f.bytes()
  let calls = 0
  assert.equal(await resumeDelivery(f.dir, () => { calls++; return true }), 'refused')
  assert.equal(calls, 0)
  assert.deepEqual(f.bytes(), before)
})

test('C2 drift during resolution with unchanged token prevents sending', t => {
  const f = fixture(t)
  const before = f.bytes().slice(0, 3)
  let sends = 0
  assert.throws(() => f.run('publish', {
    resolve() { f.inject({ ...f.grant, grantId: randomUUID() }); return request('publish') },
    compareAndSwap() { sends++; return true }
  }), core.LeaseError)
  assert.equal(sends, 0)
  assert.deepEqual(f.bytes().slice(0, 3), before)
})

test('C2 drift after send retains the obligation without recording or retrying', t => {
  const f = fixture(t)
  const before = f.bytes().slice(0, 3)
  let sends = 0
  assert.throws(() => f.run('publish', { compareAndSwap() {
    sends++
    f.inject(f.grant, { A: { enabled: false } })
    return true
  } }), core.LeaseError)
  assert.equal(sends, 1)
  assert.deepEqual(f.bytes().slice(0, 3), before)
  const { unpublished, held } = f.progress()
  assert.deepEqual([unpublished, held], [['T'], ['T']])
})

test('C3 resumed transfer and plain grants preserve early release and publication', async t => {
  for (const legacy of [false, true]) {
    const f = fixture(t, legacy)
    let token = f.token
    if (!legacy) {
      const pending = transfer(f)
      assert.equal(await resumeDelivery(f.dir, (route, key) => {
        token = key
        return route.sessionId === 'b1'
      }, pending.grantId), 'delivered')
      assert.throws(() => f.run('release'), core.LeaseError)
    }
    assert.equal(f.run('release', { token }).status, 'released')
    const cut = () => core.withStateLock(f.dir, () => core.acceptedBatchCut(f.dir, ['T']))
    assert.deepEqual(cut().openTasks, ['T'])
    assert.throws(f.progress, /receipt/)
    assert.equal(f.run('publish', { token, compareAndSwap: () => true }).status, 'published')
    assert.deepEqual(cut().openTasks, [])
    assert.throws(f.progress, /receipt/)
  }
})
