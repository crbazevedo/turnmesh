import test from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeJsonAtomic } from '../src/atomic.mjs'
import { localAuthority, resumeDelivery } from '../src/local-authority.mjs'
import { stageCustody } from '../src/recovery-custody.mjs'
import { changeTasks, claimCoordinator, confirmPublication, currentLease, beginPublisherBatch,
  publisherProgress, handoffCut, manageAttempt, statePaths, withStateLock, LeaseError } from '../src/coordinator.mjs'

test('C1 session transfer preserves accepted publication and reservation through pending delivery', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-session-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { token } = claimCoordinator(dir, 'A', { sessionId: 'a1' })
  const p = statePaths(dir)
  const digest = data => createHash('sha256').update(data).digest('hex')
  const state = () => [p.log, p.snapshot, p.pointers, p.availability].map(f => digest(readFileSync(f)))
  const binding = { taskId: 'T', operationId: 'emit', epoch: 1, harness: 'fixture', slot: 'only',
    artifact: 'candidate', base: 'a'.repeat(40), target: 'refs/heads/T', digest: 'c'.repeat(64) }
  const commit = 'b'.repeat(40)
  const request = action => ({ verified: true, binding, commit, action, evidence: 'ok', disposition: 'stopped', proof: 'exit' })
  changeTasks(dir, { action: 'add', item: { id: 'T' } }, { token })
  for (const action of ['dispatch', 'accept']) manageAttempt(dir, { token, resolve: () => request(action) })
  const pin = join(dir, 'batch.json')
  const ids = ['T']
  withStateLock(dir, () => writeJsonAtomic(pin, { ids, checkpoint: beginPublisherBatch(dir, ids).checkpoint }))
  const batch = () => JSON.parse(readFileSync(pin))
  const progress = () => withStateLock(dir, () => publisherProgress(dir, ids, batch().checkpoint))
  const accepted = progress()
  assert.deepEqual([accepted.unpublished, accepted.held], [ids, ids])
  assert.deepEqual(accepted.attempts[0].binding, binding)
  const effects = []
  let head = binding.base
  assert.throws(() => manageAttempt(dir, { token, resolve: () => request('publish'),
    compareAndSwap(binding, commit) {
      effects.push({ binding, commit })
      head = commit
      throw Error('lost response')
    } }), /lost response/)

  const transfer = localAuthority(dir, { token, sessionId: 'a1', deliver: () => false })
    .prepare({ id: 'offer', from: 'A', to: 'B' })
  assert.deepEqual(transfer.offer.openTasks, ids)
  assert.equal(transfer.moveLease(transfer.offer, 'b1'), 'committed')
  assert.equal(await transfer.deliver(), 'delivery_pending')
  const pending = currentLease(dir)
  const custody = () => stageCustody(dir, { expected: currentLease(dir), to: 'C',
    owner: { pid: process.pid, instance: 'other' }, manifest: digest(JSON.stringify(batch().checkpoint)), authorize: () => true })
  let reads = 0
  const confirm = key => confirmPublication(dir, { token: key, ...batch(), resolve: () => request('confirmPublication'),
    readReceipt() {
      reads++
      return { ...effects[0], head, marker: effects[0].commit, final: 'APPLIED_FINAL', inTransit: false, refused: false }
    } })
  const release = key => manageAttempt(dir, { token: key, resolve: () => request('release') })
  const before = state()
  for (const key of [token, pending.token]) {
    assert.throws(() => confirm(key), LeaseError)
    assert.throws(() => release(key), LeaseError)
  }
  assert.throws(custody, LeaseError)
  assert.deepEqual(state(), before)
  const replace = coordinator => withStateLock(dir, () => writeJsonAtomic(p.availability, { coordinator }))
  for (const deliveryPending of [null, undefined]) {
    replace({ ...pending, deliveryPending })
    const damaged = state()
    assert.equal(transfer.ownership(), 'uncertain')
    assert.throws(() => confirm(pending.token), LeaseError)
    assert.deepEqual(state(), damaged)
  }
  replace(pending)
  assert.deepEqual(state(), before)
  let delivered
  assert.equal(await resumeDelivery(dir, (route, value) => {
    delivered = value
    return route.holder === 'B' && route.sessionId === 'b1' && route.grantId === pending.grantId
  }, pending.grantId), 'delivered')
  assert.equal(transfer.ownership(), 'current')
  const active = state()
  assert.throws(custody, LeaseError)
  assert.throws(() => confirm(token), LeaseError)
  assert.throws(() => release(token), LeaseError)
  assert.deepEqual(state(), active)
  assert.deepEqual(progress(), accepted)
  assert.equal(reads, 0)
  assert.equal(confirm(delivered).status, 'published')
  assert.deepEqual(progress().held, ids)
  assert.deepEqual(progress().unpublished, [])
  assert.deepEqual(withStateLock(dir, () => handoffCut(dir)).openTasks, ids)
  assert.throws(() => confirm(delivered))
  assert.equal(reads, 1)
  assert.equal(release(delivered).status, 'released')
  assert.deepEqual(progress().openTasks, [])
  assert.equal(progress().lastSeq, accepted.lastSeq + 2)
  assert.deepEqual(effects, [{ binding, commit }])
})

test('C3 rehearsal entry links the isolated procedure and both executable paths', () => {
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
  const guide = read('../docs/continuity-pilot.md')
  assert.match(read('../skills/turnmesh-handoff/SKILL.md'), /\]\(\.\.\/\.\.\/docs\/continuity-pilot\.md\)/)
  for (const name of ['authority-integration', 'custody-restart']) assert(guide.includes('test/' + name + '.test.mjs'))
  for (const term of ['handoff-watch', 'resumeDelivery', 'publisherProgress', 'confirmPublication']) assert(guide.includes(term))
})
