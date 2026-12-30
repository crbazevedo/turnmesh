import { randomUUID } from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { localAuthority, resumeDelivery } from '../src/local-authority.mjs'
import { claimCoordinator, coordinatorStatus, currentLease, statePaths, changeTasks,
  withStateLock, manageAttempt, handoffCut, LeaseError } from '../src/coordinator.mjs'
import { writeJsonAtomic } from '../src/atomic.mjs'
import { assertLease, verifyAck, autoHandoffSteps, runHandoff } from '../src/handoff.mjs'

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
  const newer = { ...w.lease(), current: 'C', sessionId: 'c1', token: randomUUID(), grantId: randomUUID() }
  w.policy(newer)
  release(true)
  assert.equal(await late, 'superseded')
  assert.equal(a.giveBack(), 'superseded')
  assert.deepEqual(w.lease(), newer)
  w.add(newer.token, 'current')
  w.policy({ ...newer, token: 'other' })
  assert.throws(() => w.add('other', 'damaged'), LeaseError)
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

function handoff(t, options = {}) {
  const w = world(t), offers = [], stops = [], log = []
  const args = { id: 'repeat', from: 'A', to: 'B' }
  const host = localAuthority(w.dir, { token: w.token, sessionId: 'a1', deliver: w.deliver })
  let now = 10
  const deps = {
    authority: { prepare: q => options.wrap ? options.wrap(host.prepare(q)) : host.prepare(q) },
    now: () => now, sleep: async ms => { now += ms },
    openSession({ prompt }) {
      log.push(prompt)
      offers.push(JSON.parse(prompt.split('\n').find(line => line.startsWith('State: ')).slice(7)))
      return options.open?.(offers.length) ?? { sessionId: 'b' + offers.length }
    },
    readReply() {
      const g = w.lease()
      if (g.current === 'A') return { ack: options.ack ?? offers.at(-1), tick: { registered: true, own: true, firedAt: now, ...options.tick } }
      options.during?.(g, w)
      return { cycle: { at: now, grantId: options.other ?? g.grantId, ok: !options.fail } }
    },
    stopOld(_, pair) { stops.push(pair); return options.stop ? options.stop(w) : true }
  }
  const steps = autoHandoffSteps({ ...args, deps, maxNudges: 0, stallMs: 0, trialMs: 5, pollMs: 2, readMs: 500 })
  const run = () => runHandoff({ ...args, steps, emit(e) {
    log.push(e)
    if (e.phase === 'verify' && e.status === 'done') options.before?.(w)
  } })
  return { ...w, offers, stops, log, steps, run, deps }
}

for (const drift of ['priority', 'append']) test('C1 definite refusal preserves ' + drift, async t => {
  let snapshot
  const w = handoff(t, { before(w) {
    w.add(w.token, drift === 'append' ? 'new' : 'L', 'P0')
    snapshot = w.files()
  } })
  assert.equal((await w.run()).outcome, 'refused')
  await assert.rejects(w.steps.switch())
  assert.deepEqual(w.files(), snapshot)
  assert.equal(w.grants.length + w.stops.length, 0)
})

test('C1 lost opening requires a fresh ACK, C3 one pinned drain', async t => {
  const options = { open(n) { if (n === 1) throw Error('lost') } }
  const { steps: s, offers, lease, stops } = handoff(t, options)
  const prior = lease()
  await s.prepare()
  await assert.rejects(s.start())
  await s.start()
  assert.notEqual(offers[0].revision, offers[1].revision)
  options.ack = offers[0]
  await assert.rejects(s.verify())
  await assert.rejects(s.switch())
  assert.deepEqual(lease(), prior)
  delete options.ack
  await s.verify()
  await s.switch()
  await Promise.all([s.drain(), s.drain()])
  assert.equal(lease().sessionId, 'b2')
  assert.deepEqual(stops, [{ sessionId: 'a1', grantId: prior.grantId }])
})

for (const cut of ['opening', 'swap']) test('C1 changed capabilities before ' + cut, async t => {
  let a
  const w = handoff(t, { wrap: x => a = { ...x, retired: { ...x.retired } } })
  const before = w.files(), s = w.steps
  await s.prepare()
  if (cut === 'opening') {
    a.retired.grantId = 'different'
    await assert.rejects(s.start())
    assert.equal(w.offers.length, 0)
  } else {
    await s.start()
    await s.verify()
    delete a.deliver
    await assert.rejects(s.switch(), { outcome: 'refused' })
  }
  assert.deepEqual(w.files(), before)
})

for (const fail of [false, true]) test('C2 C3 preserve work on ' + (fail ? 'failure' : 'wrong grant timeout'), async t => {
  const w = handoff(t, { fail, other: fail ? undefined : 'stale', during(g, w) {
    w.add(g.token, 'during')
  } })
  assert.equal((await w.run()).outcome, 'returned')
  assert.deepEqual(w.grants.map(g => g.sessionId), ['b1', 'a1'])
  assert.equal(new Set([w.token, ...w.grants.map(g => g.key)]).size, 3)
  assert.ok(JSON.parse(w.files()[3]).items.some(item => item.id === 'during'))
  assert.equal(w.stops.length, 0)
  for (const g of w.grants) assert.ok(!JSON.stringify(w.log).includes(g.key))
})

for (const cut of ['during', 'stop']) test('C2 newer grant survives ' + cut, async t => {
  let newer
  const w = handoff(t, { fail: cut === 'during', [cut](...args) {
    const w = args.at(-1)
    newer = { ...w.lease(), sessionId: 'other' }
    w.policy(newer, {})
  } })
  assert.equal((await w.run()).outcome, 'superseded')
  assert.deepEqual(w.lease(), newer)
  assert.equal(w.stops.length, Number(cut === 'stop'))
})

const faults = { future: { tick: { firedAt: 11 } }, malformed: { tick: { registered: 'false' } },
  negative: { stop: () => false }, absent: { stop: () => {} } }
for (const [fault, options] of Object.entries(faults)) test('C1 C3 never conclude on ' + fault + ' evidence', async t => {
  const w = handoff(t, options), r = await w.run()
  assert.deepEqual([r.status, w.lease().current, w.stops.length], options.stop ? ['failed', 'B', 1] : ['failed', 'A', 0])
  assert.ok(!w.log.some(e => e.type === 'handoff_concluded'))
})

// B4. Publish the result but deliberately retain its slot. A completed task
// alone cannot explain its presence in the cut.
function scheduled(t, legacy = false) {
  const w = world(t, !legacy)
  const { dir, token, lease, add, files, policy } = w
  const binding = taskId => ({ taskId, operationId: taskId, epoch: 1, harness: 'fixture',
    slot: 'reserved', artifact: taskId, digest: 'd'.repeat(64), base: 'a'.repeat(40), target: 'refs/heads/' + taskId })
  const attempt = (key, taskId, action) => manageAttempt(dir, {
    token: key, compareAndSwap: () => true,
    resolve: () => ({ verified: true, action, commit: 'c'.repeat(40), evidence: 'fixture', binding: binding(taskId) })
  })
  add(token, 'held')
  for (const action of ['dispatch', 'accept', 'publish']) attempt(token, 'held', action)
  const cut = () => handoffCut(dir)
  const snapshot = () => files().slice(1)
  const offers = [], stops = [], events = [], staged = [], adopted = []
  const q = { id: 'same-ticket', from: 'A', to: 'B' }
  let now = 100
  function checkHeld() {
    assert.ok(cut().openTasks.includes('held'))
    const before = files()
    if (lease()?.current) assert.throws(() => attempt(lease().token, 'L', 'dispatch'), /slot still reserved/)
    assert.deepEqual(files(), before)
  }
  function denied(key) {
    const before = files()
    assert.throws(() => add(key, 'late'), LeaseError)
    assert.deepEqual(files(), before)
  }
  function runner(opts = {}) {
    let offer
    const deps = {
      now: () => now, sleep: async ms => { now += ms },
      openSession({ prompt }) {
        offer = JSON.parse(prompt.split('\n').find(line => line.startsWith('State: ')).slice(7))
        offers.push(offer)
        opts.open?.()
        return { sessionId: 'b1' }
      },
      readReply() {
        if (lease()?.current === 'B') return { cycle: {
          at: now, grantId: opts.oldCycle ?? lease().grantId, ok: !opts.fail
        } }
        return { ack: opts.replay ?? offer, tick: { registered: true, own: true, firedAt: now + (opts.offset ?? 0) } }
      },
      stopOld(id, old) {
        stops.push({ id, old })
        return Object.hasOwn(opts, 'receipt') ? opts.receipt : true
      }
    }
    if (legacy) Object.assign(deps, {
      legacyUnverified: true,
      readState: () => ({ ...cut(), nextAction: 'resume_coordination' }),
      readLease: lease,
      stageToken: (_, key) => { staged.push(key); return true },
      adoptToken: key => { adopted.push(key) },
      moveLease(next, expected) {
        withStateLock(dir, () => {
          const actual = lease()
          if (actual?.current !== expected.current || actual.token !== expected.token) throw Error('changed')
          writeJsonAtomic(statePaths(dir).availability, { coordinator: next })
        })
      }
    })
    else deps.authority = localAuthority(dir, { token: lease().token, sessionId: 'a1', deliver: w.deliver })
    const steps = autoHandoffSteps({ ...q, deps, maxNudges: 0, stallMs: 0, trialMs: 3, pollMs: 1 })
    return () => runHandoff({ ...q, steps, emit(e) {
      events.push(e)
      if (e.phase === 'verify' && e.status === 'done') opts.beforeSwap?.()
    } })
  }
  checkHeld()
  return { ...w, runner, cut, snapshot, checkHeld, denied, offers, stops, events, staged, adopted,
    revoke: () => policy(null, {}), conclusions: () => events.filter(e => e.type === 'handoff_concluded').length }
}

for (const legacy of [false, true]) {
  const path = legacy ? 'unverified' : 'verified'
  for (const cut of ['stable', 'revoke before ACK', 'revoke before read', 'append', 'priority']) {
    test('B4 C1 ' + path + ' cut ' + cut, async t => {
      const w = scheduled(t, legacy), initial = w.lease(), before = w.cut()
      let atCut
      function change() {
        if (cut.startsWith('revoke')) w.revoke()
        if (cut === 'append') w.add(w.token, 'new')
        if (cut === 'priority') w.add(w.token, 'L', 'P0')
        atCut = w.files()
      }
      const result = await w.runner(cut === 'revoke before read' ? { beforeSwap: change } : { open: change })()
      assert.equal(w.offers[0].lastSeq, before.lastSeq)
      assert.deepEqual(w.offers[0].openTasks, ['held'])
      assert.equal(w.cut().lastSeq, before.lastSeq + Number(cut === 'append'))
      if (cut === 'priority') assert.equal(JSON.parse(atCut[3]).items.find(x => x.id === 'L').priority, 'P0')
      const moved = cut === 'stable' || (legacy && ['append', 'priority'].includes(cut))
      assert.deepEqual(w.snapshot(), atCut.slice(1))
      assert.equal(w.stops.length, Number(moved))
      assert.equal(w.conclusions(), Number(moved))
      assert.equal(w.grants.length + w.staged.length, Number(moved))
      assert.equal(w.adopted.length, 0)
      if (moved) {
        assert.equal(result.status, 'concluded')
        assert.equal(w.lease().current, 'B')
        assert.notEqual(w.lease().token, initial.token)
        w.denied(initial.token)
      } else {
        assert.equal(result.phase, 'switch')
        assert.equal(result.status, 'failed')
        if (!legacy) assert.equal(result.outcome, 'refused')
        assert.deepEqual(w.files(), atCut)
        if (!cut.startsWith('revoke')) {
          assert.equal((await w.runner()()).status, 'concluded')
          assert.notEqual(w.offers[0].revision, w.offers[1].revision)
          assert.equal(w.stops.length, 1)
        }
      }
      w.checkHeld()
    })
  }

  for (const replay of ['fresh', 'ack', 'tick', 'cycle', 'negative stop', 'absent stop']) {
    test('B4 C2 C3 ' + path + ' retry ' + replay, async t => {
      const w = scheduled(t, legacy), work = w.snapshot()
      const first = await w.runner({ fail: true })()
      assert.equal(first.status, 'failed')
      if (!legacy) assert.equal(first.outcome, 'returned')
      const returned = w.lease()
      assert.equal(returned.current, 'A')
      const stale = legacy ? w.staged[0] : w.grants[0].key
      assert.equal(new Set([w.token, stale, returned.token]).size, 3)
      assert.equal(legacy ? w.adopted[0] : w.grants[1].key, returned.token)
      assert.equal(w.stops.length, 0)
      assert.deepEqual(w.snapshot(), work)
      w.denied(w.token)
      w.denied(stale)
      w.checkHeld()
      const options = {
        fresh: {}, ack: { replay: w.offers[0] }, tick: { offset: 1 },
        cycle: { oldCycle: legacy ? 'previous' : w.grants[0].grantId },
        'negative stop': { receipt: false }, 'absent stop': { receipt: undefined }
      }
      const result = await w.runner(options[replay])()
      assert.equal(w.offers[0].handoffId, w.offers[1].handoffId)
      assert.equal(w.offers[0].lastSeq, w.offers[1].lastSeq)
      if (!legacy) assert.notEqual(w.offers[0].revision, w.offers[1].revision)
      const refused = !legacy && ['ack', 'tick'].includes(replay)
      const rollback = !legacy && replay === 'cycle'
      const uncertain = !legacy && replay.endsWith('stop')
      if (refused || rollback) {
        assert.equal(result.outcome, refused ? 'refused' : 'returned')
        if (refused) assert.deepEqual(w.lease(), returned)
        else {
          assert.equal(w.lease().current, 'A')
          w.denied(returned.token)
          w.denied(w.grants[2].key)
        }
        assert.equal(w.stops.length + w.conclusions(), 0)
        assert.deepEqual(w.snapshot(), work)
        assert.equal((await w.runner()()).status, 'concluded')
      } else if (uncertain) {
        assert.equal(result.outcome, 'uncertain')
        assert.equal(result.phase, 'drain')
      } else assert.equal(result.status, 'concluded')
      assert.equal(w.lease().current, 'B')
      assert.equal(w.stops.length, 1)
      assert.equal(w.conclusions(), Number(!uncertain))
      if (!legacy) {
        const retired = rollback ? w.grants[3] : returned
        assert.deepEqual(w.stops[0], { id: 'same-ticket', old: { sessionId: 'a1', grantId: retired.grantId } })
        assert.equal(w.grants.at(-1).grantId, w.lease().grantId)
        for (const g of w.grants.slice(0, -1)) w.denied(g.key)
      }
      w.denied(w.token)
      w.denied(stale)
      w.denied(returned.token)
      assert.deepEqual(w.snapshot(), work)
      w.checkHeld()
      w.add(w.lease().token, 'successor')
      assert.ok(JSON.parse(w.files()[3]).items.some(item => item.id === 'successor'))
      w.checkHeld()
    })
  }
}
