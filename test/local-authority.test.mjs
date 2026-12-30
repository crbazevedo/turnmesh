import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { localAuthority, resumeDelivery } from '../src/local-authority.mjs'
import { claimCoordinator, coordinatorStatus, currentLease, statePaths, changeTasks,
  withStateLock, manageAttempt, LeaseError } from '../src/coordinator.mjs'
import { writeJsonAtomic } from '../src/atomic.mjs'
import { assertLease, verifyAck } from '../src/handoff.mjs'

function world(t, enrolled = true) {
  const dir = mkdtempSync(join(tmpdir(), 'tm-local-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { token } = enrolled ? claimCoordinator(dir, 'A', { sessionId: 'a1' }) : claimCoordinator(dir, 'A')
  const p = statePaths(dir), lease = () => currentLease(dir), grants = []
  const add = (key, id = 'L', priority = 'P1') => changeTasks(dir, { action: 'add', item: { id, priority } }, { token: key })
  add(token)
  const files = () => [p.availability, p.log, p.snapshot, p.pointers].map(f => readFileSync(f, 'utf8'))
  const policy = (coordinator, harnesses) => withStateLock(dir, () => writeJsonAtomic(p.availability, { coordinator, harnesses }))
  const deliver = (route, key) => {
    withStateLock(dir, () => assert.ok(lease().token === key), { timeoutMs: 0 })
    grants.push({ ...route, key })
    return true
  }
  async function prepare(options = {}) {
    return localAuthority(dir, { token, sessionId: 'a1', deliver, lockWaitMs: 0, ...options })
      .prepare({ id: 'repeat', from: 'A', to: 'B' })
  }
  return { dir, token, lease, add, files, policy, deliver, prepare, grants }
}

test('C1 enrollment is explicit and an accepted revision is required', async t => {
  const w = world(t)
  assert.equal(w.lease().sessionId, 'a1')
  await assert.rejects(world(t, false).prepare())
  await assert.rejects(w.prepare({ sessionId: 'other' }))
  await assert.rejects(w.prepare({ token: 'repeat' }))
  const a = await w.prepare(), b = await w.prepare()
  assert.equal(verifyAck(a.offer, b.offer).ok, false)
  assert.equal(a.moveLease(b.offer, 'b1'), 'refused')
  assert.equal(a.moveLease(a.offer, 'b1'), 'refused')
  assert.equal(b.moveLease(b.offer, 'a1'), 'refused')
  w.policy(null, { A: { available: false, sessionId: 'registered' } })
  assert.throws(() => claimCoordinator(w.dir, 'A', { sessionId: undefined }))
})

for (const drift of ['metadata', 'append', 'disabled', 'revoked', 'rotated', 'other session']) {
  test('C1 leave the changed state intact on ' + drift, async t => {
    const w = world(t)
    if (drift === 'other session') w.policy(w.lease(), { B: { sessionId: 'b2' } })
    const a = await w.prepare()
    if (drift === 'metadata') w.add(w.token, 'L', 'P0')
    if (drift === 'append') w.add(w.token, 'another')
    if (drift === 'disabled') w.policy(w.lease(), { B: { enabled: false } })
    if (drift === 'revoked') w.policy(null)
    if (drift === 'rotated') w.policy({ ...w.lease(), token: 'replaced' })
    const before = w.files()
    assert.equal(a.moveLease(a.offer, 'b1'), 'refused')
    assert.equal(await a.deliver(), 'refused')
    assert.deepEqual(w.files(), before)
  })
}

test('C2 pending fences every holder until a protected retry confirms the same grant', async t => {
  const w = world(t)
  const a = await w.prepare({ deliver: (route, key) => { w.deliver(route, key); throw Error(key) } })
  assert.equal(a.moveLease(a.offer, 'b1'), 'committed')
  assert.equal(await a.deliver(), 'delivery_pending')
  const g = w.lease(), before = w.files()
  assert.equal(coordinatorStatus(w.dir).deliveryPending, true)
  for (const key of [w.token, g.token]) assert.throws(() => w.add(key, 'late'), LeaseError)
  assert.throws(() => assertLease(g, g.token))
  assert.throws(() => manageAttempt(w.dir, { token: g.token }), LeaseError)
  const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
  const child = spawnSync(process.execPath, [cli, 'handoff-watch', w.dir], { encoding: 'utf8' })
  assert.equal(JSON.parse(child.stdout).status, 'delivery_pending')
  assert.deepEqual(w.files(), before)
  const host = localAuthority(w.dir, { sessionId: 'b1', token: g.token, deliver: w.deliver })
  assert.throws(() => host.prepare({ id: 'next', from: 'B', to: 'C' }))
  assert.equal(await resumeDelivery(w.dir, w.deliver), 'delivered')
  assert.deepEqual(w.grants[0], w.grants[1])
  assert.equal(w.grants[1].sessionId, 'b1')
  for (const key of [w.token, a.offer.revision, 'repeat', g.grantId]) assert.throws(() => w.add(key), LeaseError)
  w.add(g.token, 'trial')
  assert.equal(a.giveBack(), 'committed')
  assert.equal(await a.deliver(), 'delivery_pending')
  assert.equal(await resumeDelivery(w.dir, w.deliver), 'delivered')
  const returned = w.lease()
  assert.equal(new Set([w.token, g.token, returned.token]).size, 3)
  assert.equal(returned.sessionId, 'a1')
  assert.throws(() => w.add(g.token), LeaseError)
  w.add(returned.token, 'returned')
  const [, log, snapshot, pointers] = w.files()
  assert.deepEqual(JSON.parse(pointers).items.map(i => i.id), ['L', 'trial', 'returned'])
  const visible = JSON.stringify([log, snapshot, pointers, coordinatorStatus(w.dir), a])
  for (const key of [w.token, g.token, returned.token]) assert(!visible.includes(key))
})

test('C2 delayed confirmation and rollback cannot overwrite a newer owner', async t => {
  const w = world(t)
  let release
  const a = await w.prepare({ deliver: () => new Promise(resolve => { release = resolve }) })
  assert.equal(a.moveLease(a.offer, 'b1'), 'committed')
  const late = a.deliver()
  assert.equal(await resumeDelivery(w.dir, w.deliver), 'delivered')
  const newer = { ...w.lease(), current: 'C', sessionId: 'c1', token: 'other' }
  w.policy(newer)
  release(true)
  assert.equal(await late, 'superseded')
  assert.equal(a.giveBack(), 'superseded')
  assert.deepEqual(w.lease(), newer)
  w.add(newer.token, 'current')
})

test('C2 recover after process death between swap and delivery', { skip: process.platform === 'win32' }, async t => {
  const w = world(t)
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { localAuthority } from '${new URL('../src/local-authority.mjs', import.meta.url)}'
    import { currentLease } from '${new URL('../src/coordinator.mjs', import.meta.url)}'
    const dir = process.cwd()
    const a = localAuthority(dir, { token: currentLease(dir).token, sessionId: 'a1', deliver() {} })
      .prepare({ id: 'repeat', from: 'A', to: 'B' })
    if (a.moveLease(a.offer, 'b1') === 'committed') process.kill(process.pid, 'SIGKILL')
  `], { cwd: w.dir, timeout: 10000 })
  assert.equal(child.signal, 'SIGKILL')
  const prior = w.lease()
  assert.equal(await resumeDelivery(w.dir, w.deliver), 'delivered')
  assert.deepEqual(w.lease(), { ...prior, deliveryPending: false })
  w.add(w.grants[0].key, 'after')
})

for (const schedule of ['unlocked control', 'locked forward', 'locked return']) {
  test('C3 writer paused after authorization · ' + schedule, async t => {
    const w = world(t), a = schedule === 'unlocked control' ? null : await w.prepare()
    if (schedule === 'locked return') {
      assert.equal(a.moveLease(a.offer, 'b1'), 'committed')
      assert.equal(await a.deliver(), 'delivered')
    }
    const prior = w.lease(), end = Date.now() + 10000
    const worker = spawn(process.execPath, ['--input-type=module', '-e', `
      import { changeTasks, currentLease } from '${new URL('../src/coordinator.mjs', import.meta.url)}'
      import { existsSync, writeFileSync } from 'node:fs'
      const dir = process.cwd(), end = Date.now() + 12000
      changeTasks(dir, { action: 'add', item: { id: 'interleaved' } }, {
        token: currentLease(dir).token, now() {
          writeFileSync('ready', '1')
          while (!existsSync('release')) {
            if (Date.now() > end) throw Error('barrier expired')
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
          }
          return new Date().toISOString()
        }
      })
    `], { cwd: w.dir, stdio: 'ignore' })
    const closed = new Promise(resolve => worker.once('close', resolve))
    try {
      while (!existsSync(join(w.dir, 'ready'))) {
        assert(Date.now() < end && worker.exitCode === null)
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      if (!a) {
        writeJsonAtomic(statePaths(w.dir).availability, { coordinator: { current: 'X', token: 'control' } })
        assert.equal(w.lease().current, 'X')
      } else {
        const result = schedule === 'locked forward' ? a.moveLease(a.offer, 'b1') : a.giveBack()
        assert.notEqual(result, 'committed')
        assert.deepEqual(w.lease(), prior)
      }
    } finally {
      writeFileSync(join(w.dir, 'release'), '1')
      assert.equal(await closed, 0)
    }
    assert(JSON.parse(w.files()[3]).items.some(i => i.id === 'interleaved'))
  })
}

test('C1 private setup and read faults leave no writable offer', async t => {
  const w = world(t)
  assert.throws(() => localAuthority(w.dir, { get token() { throw Error('private') } }), /^Error: private host required$/)
  const a = await w.prepare()
  writeFileSync(statePaths(w.dir).availability, '{')
  assert.equal(a.moveLease(a.offer, 'b1'), 'refused')
  assert.equal(w.files()[0], '{')
  await assert.rejects(w.prepare(), /^Error: preparation refused$/)
})

test('C2 recheck eligibility after private delivery and before retry', async t => {
  const w = world(t)
  const a = await w.prepare({ deliver: () => { w.policy(w.lease(), { B: { enabled: false } }); return true } })
  assert.equal(a.moveLease(a.offer, 'b1'), 'committed')
  assert.equal(await a.deliver(), 'delivery_pending')
  assert.equal(await resumeDelivery(w.dir, w.deliver), 'refused')
  assert.equal(w.grants.length, 0)
  assert.throws(() => w.add(w.lease().token), LeaseError)
})

for (const policy of [{ enabled: null }, { start: 'none' }, { headroomPct: 1 }, { headroomCeilingPct: 0 }, { billsPastPlan: true }]) {
  test('C1 enforce successor exclusions ' + JSON.stringify(policy), async t => {
    const w = world(t)
    w.policy(w.lease(), { B: policy })
    await assert.rejects(w.prepare(), /preparation refused/)
    w.policy(null, { A: policy })
    assert.throws(() => claimCoordinator(w.dir, 'A', { sessionId: 'a1' }))
  })
}
