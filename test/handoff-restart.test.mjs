import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { spawnSync } from 'node:child_process'
import { claimCoordinator, currentLease, statePaths, changeTasks, manageAttempt, handoffCut } from '../src/coordinator.mjs'
import { autoHandoffSteps, runHandoff } from '../src/handoff.mjs'
import { localAuthority } from '../src/local-authority.mjs'

async function lab(t, fail, wrap = a => a, readMs = 500) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'tm-open-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const { token } = claimCoordinator(dir, 'A', { sessionId: 'a' })
  const lease = () => currentLease(dir), deliveries = [], stops = []
  const auth = localAuthority(dir, { token, sessionId: 'a',
    deliver: route => { deliveries.push(route.grantId); return true } })
  let ack, now = 10
  const deps = {
    authority: { prepare: q => wrap(auth.prepare(q)) },
    now: () => now, sleep: async ms => { now += ms },
    stopOld(_, old) { stops.push(old); return { ticks: 1, watchers: 0 } },
    openSession({ prompt }) {
      ack = JSON.parse(prompt.split('\n').find(l => l.startsWith('State: ')).slice(7))
      return { sessionId: 'b' }
    },
    readReply: () => ({ ack, tick: { registered: true, own: true, firedAt: now },
      cycle: { ok: !fail, at: now, grantId: lease().grantId } })
  }
  const s = autoHandoffSteps({ id: 'h', from: 'A', to: 'B', deps, stallMs: 0,
    trialMs: 5, readMs, pollMs: 1, maxNudges: 0 })
  await s.prepare()
  await s.start()
  await s.verify()
  return { dir, file: statePaths(dir).availability, s, deliveries, stops, lease }
}

// Each cut targets a single store operation. The four writes install B,
// acknowledge B, return to A and acknowledge A, in that order.
for (const cut of [1, 2, 3, 4]) for (const fault of ['before', 'after', 'unreadable']) {
  test('C2 C3 write ' + cut + ' / ' + fault, async t => {
    const { s, file, lease, dir, deliveries, stops } = await lab(t, cut > 2)
    const prior = lease()
    const { renameSync, readFileSync } = fs
    let writes = 0, outcome
    try {
      fs.renameSync = (src, dst) => {
        if (dst !== file || ++writes !== cut) return renameSync(src, dst)
        if (fault !== 'before') renameSync(src, dst)
        throw Error('lost response')
      }
      fs.readFileSync = (f, ...args) => {
        if (f === file && writes === cut && fault === 'unreadable') throw Error('offline')
        return readFileSync(f, ...args)
      }
      syncBuiltinESMExports()
      outcome = await s.switch().then(() => 'ok', e => e.outcome)
    } finally {
      Object.assign(fs, { renameSync, readFileSync })
      syncBuiltinESMExports()
    }
    const expected = fault === 'unreadable' ? 'uncertain' : fault === 'after' ?
      (cut > 2 ? 'returned' : 'ok') : ['refused','delivery_pending','return_pending','delivery_pending'][cut - 1]
    assert.equal(outcome, expected)
    assert.equal(writes, fault === 'after' ? (cut > 2 ? 4 : 2) : cut)
    assert.equal(deliveries.length, Math.floor(writes / 2))
    await assert.rejects(s.switch())
    if (expected === 'ok') await s.drain()
    else await assert.rejects(s.drain())
    assert.equal(stops.length, Number(expected === 'ok'))
    const installed = lease()
    const commits = writes - Number(fault === 'before')
    assert.equal(installed.current, commits === 1 || commits === 2 ? 'B' : 'A')
    assert.equal(installed.deliveryPending, commits % 2 === 1)
    assert.equal(installed.grantId === prior.grantId, commits === 0)
    if (fault !== 'unreadable') return
    // A new host knows only the recorded state. Retry twice, delivering
    // only an outstanding grant and never minting another one.
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { resumeDelivery } from '${new URL('../src/local-authority.mjs', import.meta.url)}'
      const ids = []
      for (let i = 0; i < 2; i++) {
        const r = await resumeDelivery(process.cwd(), route => { ids.push(route.grantId); return true })
        if (r !== 'delivered') process.exit(1)
      }
      console.log(JSON.stringify(ids))
    `], { cwd: dir, encoding: 'utf8', timeout: 10000 })
    assert.equal(child.status, 0, child.stderr)
    assert.deepEqual(JSON.parse(child.stdout), installed.deliveryPending ? [installed.grantId] : [])
    assert.deepEqual(lease(), { ...installed, deliveryPending: false })
  })
}

for (const slow of [false, true]) test('C2 delayed confirmation, blocked scheduler ' + slow, async t => {
  let release, done
  const wait = new Promise(resolve => { release = resolve })
  const { s, stops, lease } = await lab(t, false, a => ({ ...a, deliver() {
    if (slow) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 80)
    return done = slow ? a.deliver() : wait.then(a.deliver)
  } }), 40)
  const outcome = await s.switch().catch(e => e.outcome)
  release()
  assert.equal(await done, 'delivered')
  assert.equal(outcome, 'uncertain')
  assert.equal(lease().current, 'B')
  assert.equal(lease().deliveryPending, false)
  await assert.rejects(s.drain())
  assert.equal(stops.length, 0)
})

// B4. Resolve barriers explicitly. Neither process speed nor a timer picks the winner.
function barrier() {
  let release
  const wait = new Promise(resolve => { release = resolve })
  return { wait, release }
}

function scheduledRestart(t, options = {}) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'tm-restart-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const { token } = claimCoordinator(dir, 'A', { sessionId: 'a' })
  changeTasks(dir, { action: 'add', item: { id: 'work' } }, { token })
  manageAttempt(dir, { token, resolve: () => ({ verified: true, action: 'dispatch',
    binding: { taskId: 'work', operationId: 'op', epoch: 1, harness: 'fixture', slot: 'busy',
      artifact: 'out', digest: 'd'.repeat(64), base: 'a'.repeat(40), target: 'refs/heads/work' }
  }) })
  const p = statePaths(dir), lease = () => currentLease(dir)
  const records = () => [p.log, p.snapshot, p.pointers].map(f => fs.readFileSync(f, 'utf8'))
  const before = records(), prior = lease(), availability = fs.readFileSync(p.availability)
  const routes = [], stops = [], events = [], offers = [], reads = []
  const entered = barrier(), finish = barrier()
  let now = 20, host
  const auth = localAuthority(dir, { token, sessionId: 'a', deliver(route) {
    routes.push(route)
    return true
  } })
  const args = { id: 'repeat', from: 'A', to: 'B' }
  const deps = {
    authority: { prepare(q) {
      const a = auth.prepare(q)
      host = { ...a, retired: { ...a.retired } }
      return host
    } },
    now: () => now, sleep: async ms => { now += ms }, sendMessage() {},
    stopOld(id, old) { stops.push({ id, old }); return { ticks: 1, watchers: 1 } },
    async openSession({ prompt }) {
      const n = offers.push(JSON.parse(prompt.split('\n').find(line => line.startsWith('State: ')).slice(7)))
      if (n === 1 && options.delay === 'open') { entered.release(); await finish.wait }
      return { sessionId: 'b' + n }
    },
    async readReply(sid) {
      reads.push(sid)
      const installed = lease()
      if (installed.current === 'B') {
        if (options.clock === 'trial') now--
        return { cycle: { grantId: installed.grantId, at: now, ok: true } }
      }
      const tick = { registered: true, own: true, firedAt: now }
      const ack = offers[Number(sid.slice(1)) - 1]
      if (sid === 'b1' && options.delay === 'verify') { entered.release(); await finish.wait }
      if (options.clock === 'verify') now--
      return { ack, tick }
    }
  }
  const s = autoHandoffSteps({ ...args, deps, maxNudges: 1, stallMs: 0, pollMs: 1, trialMs: 5 })
  const run = () => runHandoff({ ...args, steps: s, emit(e) {
    events.push(e)
    if (e.status === 'done' && e.phase === options.after) options.mutate(deps, host)
  } })
  function verifyState(winner = null, stopped = false) {
    assert.deepEqual(records(), before)
    assert.deepEqual(handoffCut(dir).openTasks, ['work'])
    if (!winner) {
      assert.deepEqual(fs.readFileSync(p.availability), availability)
      assert.deepEqual(lease(), prior)
      assert.deepEqual(routes, [])
    } else {
      const g = lease()
      assert.equal(g.current, 'B')
      assert.equal(g.sessionId, winner)
      assert.equal(g.deliveryPending, false)
      assert.notEqual(g.grantId, prior.grantId)
      assert.notEqual(g.token, token)
      assert.deepEqual(routes, [{ holder: 'B', sessionId: winner, grantId: g.grantId }])
    }
    assert.deepEqual(stops, stopped ? [{ id: args.id, old: { sessionId: 'a', grantId: prior.grantId } }] : [])
  }
  return { s, run, verifyState, entered, finish, offers, reads, events }
}

for (const delay of ['open', 'verify']) for (const order of ['serial', 'before ACK', 'after ACK', 'after drain']) {
  test('B4 C2 ' + delay + ' completes ' + order, { timeout: 5000 }, async t => {
    const { s, entered, finish, offers, reads, verifyState } = scheduledRestart(t, { delay })
    await s.prepare()
    if (delay === 'verify') await s.start()
    const first = delay === 'verify' ? s.verify() : s.start()
    await entered.wait
    async function release() {
      finish.release()
      await assert.rejects(first, { outcome: 'refused' })
    }
    const serial = order === 'serial'
    if (serial) {
      finish.release()
      await first
    } else {
      await s.start()
      assert.notEqual(offers[0].revision, offers[1].revision)
      if (order === 'before ACK') await release()
    }
    if (!serial || delay === 'open') await s.verify()
    if (order === 'after ACK') await release()
    verifyState()
    await s.switch()
    await Promise.all([s.drain(), s.drain()])
    if (order === 'after drain') await release()
    await assert.rejects(s.switch())
    const winner = serial ? 'b1' : 'b2'
    assert.deepEqual(reads.slice(-2), [winner, winner])
    verifyState(winner, true)
  })
}

const capabilities = [
  'authority', 'authority.prepare', 'openSession', 'readReply', 'stopOld', 'now', 'sleep', 'sendMessage',
  'host.moveLease', 'host.deliver', 'host.giveBack', 'host.ownership', 'host.grantId',
  'host.retired', 'host.retired.grantId', 'host.retired.sessionId',
  'host.offer', 'host.offer.revision', 'host.offer.handoffId', 'host.offer.lastSeq',
  'host.offer.nextAction', 'host.offer.openTasks'
]
for (const after of ['prepare', 'verify']) {
  for (const field of ['stable', ...capabilities, 'replace session', 'replace grant']) {
    test('B4 C3 after ' + after + ' / ' + field, async t => {
      const w = scheduledRestart(t, { after, mutate(deps, host) {
        if (field === 'stable') return
        if (field === 'replace session') { host.retired.sessionId = 'b1'; return }
        if (field === 'replace grant') { host.retired.grantId = 'different'; return }
        const path = field.split('.'), last = path.pop()
        const parent = path.reduce((obj, key) => obj[key], { ...deps, host })
        if (path.length) delete parent[last]
        else delete deps[last]
      } })
      const r = await w.run()
      if (field === 'stable') {
        assert.equal(r.status, 'concluded')
        return w.verifyState('b1', true)
      }
      assert.equal(w.offers.length, Number(after === 'verify'))
      assert.deepEqual([r.status, r.phase, r.outcome], ['failed', after === 'prepare' ? 'start' : 'switch', 'refused'])
      assert.ok(!w.events.some(e => e.type === 'handoff_concluded'))
      await assert.rejects(w.s.switch())
      w.verifyState()
    })
  }
}

for (const clock of ['stable', 'verify', 'trial', 'missing at swap', 'throws at swap', 'retired pair after swap']) {
  test('B4 C3 clock and identity / ' + clock, async t => {
    const w = scheduledRestart(t, { clock, after: clock === 'retired pair after swap' ? 'switch' : 'verify',
      mutate(deps, host) {
        if (clock === 'missing at swap') deps.now = () => NaN
        if (clock === 'throws at swap') deps.now = () => { throw Error('private detail') }
        if (clock === 'retired pair after swap') Object.assign(host.retired, { sessionId: 'b1', grantId: host.grantId() })
      } })
    const r = await w.run()
    assert.ok(!JSON.stringify(w.events).includes('private detail'))
    if (clock === 'stable' || clock === 'retired pair after swap') {
      assert.equal(r.status, 'concluded')
      return w.verifyState('b1', true)
    }
    assert.equal(r.status, 'failed')
    assert.equal(r.outcome, clock === 'trial' ? 'uncertain' : 'refused')
    await assert.rejects(w.s.switch())
    await assert.rejects(w.s.drain())
    w.verifyState(clock === 'trial' ? 'b1' : null)
  })
}
