import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import fs from 'node:fs'
import * as core from '../src/coordinator.mjs'
import { stageCustody, activateCustody } from '../src/recovery-custody.mjs'
import { writeJsonAtomic } from '../src/atomic.mjs'

function fixture(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'tm-pin-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const { token } = core.claimCoordinator(dir, 'initial')
  const lease = () => core.currentLease(dir)
  const p = core.statePaths(dir)
  const bytes = () => [p.availability, p.log, p.snapshot, p.pointers].map(f => fs.readFileSync(f, 'utf8'))
  return { dir, token, lease, p, bytes }
}

const pin = 'a'.repeat(64)
const owner = n => ({ pid: n, instance: 'holder-' + n })
const activate = (dir, handle, ack = handle.offer) =>
  activateCustody(dir, { handle, ack, validate: () => true })

for (const fault of ['pending', 'active', 'null', 'missing digest', 'missing owner', 'bad sequence', 'stale offer', 'same instance', 'mixed']) {
  test('C-F01 preserve grant on invalid recovery: ' + fault, t => {
    const { dir, lease, p, bytes } = fixture(t)
    core.changeTasks(dir, { action: 'add', item: { id: 'T' } }, { token: lease().token })
    const stage = (manifest, identity) => stageCustody(dir, {
      expected: lease(), to: 'next', owner: identity, manifest, authorize: () => true
    })
    const first = stage(pin, owner(1))
    if (!['pending', 'stale offer'].includes(fault)) activate(dir, first)
    const record = JSON.parse(fs.readFileSync(p.availability))
    const g = record.coordinator
    if (fault === 'stale offer') g.pendingRecovery.offer.lastSeq++
    if (fault === 'null') g.recoveryOrigin = null
    if (fault === 'missing digest') delete g.recoveryOrigin.manifest
    if (fault === 'missing owner') delete g.recoveryOrigin.owner
    if (fault === 'bad sequence') g.recoveryOrigin.atSeq = -1
    if (fault === 'mixed') g.pendingRecovery = null
    writeJsonAtomic(p.availability, record)
    const before = bytes()
    const manifest = ['pending', 'active'].includes(fault) ? 'b'.repeat(64) : pin
    assert.throws(() => stage(manifest, fault === 'same instance' ? owner(1) : owner(2)), core.LeaseError)
    assert.deepEqual(bytes(), before)
    if (['pending', 'active', 'same instance'].includes(fault)) {
      const fresh = stage(pin, owner(2))
      assert.throws(() => activate(dir, fresh, first.offer), core.LeaseError)
      assert.equal(activate(dir, fresh).recoveryOrigin.manifest, pin)
    }
  })
}

function request(id, action) {
  return { action, verified: true, evidence: 'accepted ' + id, commit: (id === 'A' ? 'b' : 'c').repeat(40),
    binding: { taskId: id, operationId: 'op-' + id, epoch: 1, harness: 'fixture', slot: id,
      artifact: id, digest: 'd'.repeat(64), base: 'a'.repeat(40), target: 'refs/heads/' + id } }
}

// A separate destination persists one write per target. A returns a receipt.
// B commits there but loses the response and has no local publication event.
function publishPair(token) {
  const compareAndSwap = (binding, commit) => {
    const id = binding.taskId
    fs.writeFileSync('head-' + id, commit, { flag: 'wx' })
    fs.writeFileSync('marker-' + id, JSON.stringify({ binding, commit }), { flag: 'wx' })
    fs.appendFileSync('applied', id)
    if (id === 'B') throw Error('lost reply')
    return true
  }
  const send = id => core.manageAttempt(process.cwd(), { token, compareAndSwap, resolve: () => request(id, 'publish') })
  assert.equal(send('A').status, 'published')
  assert.throws(() => send('B'), /lost reply/)
}

test('C-F01 two activated hosts die with one receipt and both reservations held',
  { skip: process.platform === 'win32' }, t => {
    const { dir, lease, token, bytes } = fixture(t)
    const ids = ['A', 'B']
    for (const id of ids) {
      core.changeTasks(dir, { action: 'add', item: { id } }, { token })
      for (const action of ['dispatch','accept']) core.manageAttempt(dir, { token, resolve: () => request(id, action) })
    }
    const checkpoint = order => core.withStateLock(dir, () => core.beginPublisherBatch(dir, order).checkpoint)
    const hash = point => createHash('sha256').update(JSON.stringify(point)).digest('hex')
    const original = checkpoint(ids), reversed = checkpoint(['B', 'A'])
    const manifest = hash(original), foreign = hash(reversed)
    assert.notEqual(manifest, foreign)
    const progress = () => core.withStateLock(dir, () => core.publisherProgress(dir, ids, original))
    const read = name => fs.readFileSync(join(dir, name), 'utf8')
    let previous
    for (const instance of ['second', 'third']) {
      const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
        import assert from 'node:assert/strict'
        import fs from 'node:fs'
        import * as core from '${new URL('../src/coordinator.mjs', import.meta.url)}'
        import { stageCustody, activateCustody } from '${new URL('../src/recovery-custody.mjs', import.meta.url)}'
        ${request}
        ${publishPair}
        const dir = process.cwd()
        const lost = ${JSON.stringify(previous ?? null)}
        const handle = stageCustody(dir, { expected: core.currentLease(dir), to: '${instance}',
          owner: { pid: process.pid, instance: '${instance}' }, manifest: '${manifest}',
          authorize: old => lost ? old.recoveryOrigin.owner.pid === lost.pid &&
            old.recoveryOrigin.owner.instance === lost.instance : old.current === 'initial' })
        const grant = activateCustody(dir, { handle, ack: handle.offer, validate: () => true })
        if (!lost) {
          const intent = request('A', 'confirmPublication')
          assert.throws(() => core.confirmPublication(dir, { token: grant.token, ids: ['B', 'A'],
            checkpoint: ${JSON.stringify(reversed)}, resolve: () => intent,
            readReceipt: () => assert.fail('substituted manifest reached reader') }), core.LeaseError)
          publishPair(grant.token)
        }
        process.kill(process.pid, 'SIGKILL')
      `], { cwd: dir, encoding: 'utf8', timeout: 10000 })
      assert.ifError(child.error)
      assert.equal(child.signal, 'SIGKILL', child.stderr)
      previous = { pid: child.pid, instance }
      const origin = lease().recoveryOrigin
      assert.equal(origin.owner.pid, child.pid)
      assert.equal(origin.owner.instance, instance)
      assert.equal(origin.manifest, manifest)
      assert.deepEqual(progress().held, ids)
      assert.deepEqual(progress().unpublished, ['B'])
      const before = bytes()
      assert.throws(() => stageCustody(dir, { expected: lease(), to: 'replacement', manifest: foreign,
        owner: { pid: process.pid, instance: 'fresh' }, authorize: () => true }), core.LeaseError)
      assert.deepEqual(bytes(), before)
      assert.equal(read('applied'), 'AB')
    }
    const lost = lease()
    const h = stageCustody(dir, { expected: lost, to: 'replacement', manifest,
      owner: { pid: process.pid, instance: 'fresh' }, authorize: old =>
        old.recoveryOrigin.owner.pid === previous.pid && old.recoveryOrigin.owner.instance === previous.instance })
    const active = activate(dir, h)
    const marker = JSON.parse(read('marker-B'))
    const confirm = (grant, final) => core.confirmPublication(dir, {
      token: grant, ids, checkpoint: original, resolve: () => request('B', 'confirmPublication'),
      readReceipt: () => ({ ...marker, head: read('head-B'), marker: marker.commit,
        final, inTransit: false, refused: false })
    })
    assert.throws(() => core.manageAttempt(dir, { token: active.token, resolve: () =>
      ({ ...request('B', 'release'), disposition: 'stopped', proof: 'early' }) }))
    assert.throws(() => confirm(lost.token, 'APPLIED_FINAL'), core.LeaseError)
    assert.throws(() => confirm(active.token, 'UNKNOWN'), /unconfirmed/)
    assert.deepEqual(progress().unpublished, ['B'])
    assert.equal(confirm(active.token, 'APPLIED_FINAL').status, 'published')
    assert.throws(() => confirm(active.token, 'APPLIED_FINAL'))
    assert.deepEqual(progress().unpublished, [])
    assert.deepEqual(progress().held, ids)
    for (const id of ids) {
      const release = proof => core.manageAttempt(dir, { token: active.token, resolve: () =>
        ({ ...request(id, 'release'), disposition: 'stopped', proof }) })
      assert.throws(() => release(''), /missing release proof/)
      assert(progress().held.includes(id))
      assert.equal(release('fixture stopped ' + id).status, 'released')
    }
    assert.deepEqual(progress().held, [])
    assert.deepEqual(progress().openTasks, [])
    assert.equal(read('applied'), 'AB')
  })
