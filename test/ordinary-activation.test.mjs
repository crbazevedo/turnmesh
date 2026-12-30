import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeJsonAtomic } from '../src/atomic.mjs'
import { changeTasks, claimCoordinator, currentLease, LeaseError, statePaths, withStateLock } from '../src/coordinator.mjs'
import { recordDiscovery } from '../src/discovery.mjs'
import { localAuthority, resumeDelivery } from '../src/local-authority.mjs'

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const run = { loop: 'bug_hunt', project: 'turnmesh', looked: ['src/cli.mjs'], filed: [], nothingBecause: 'fixture' }
const start = { action: 'start', ids: ['T'], harness: 'worker', operationId: 'launch' }
const add = { action: 'add', item: { id: 'U' } }
const commands = [
  ['coordinate', 'add', JSON.stringify(add.item)],
  ['coordinate', 'start', 'T', 'worker', '--operation-id', 'launch'],
  ['discovery-record', JSON.stringify(run)],
  ['heartbeat']
]

function setup(t, mode = 'session') {
  const dir = mkdtempSync(join(tmpdir(), 'ordinary-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const p = statePaths(dir)
  const beat = join(dir, 'coordinator-alive.json')
  const token = mode === 'free' ? null : claimCoordinator(dir, 'A', mode === 'session' ? { sessionId: 'a' } : {}).token
  changeTasks(dir, { action: 'add', item: { id: 'T' } }, { token })
  const install = (coordinator, harnesses) => withStateLock(dir, () => writeJsonAtomic(p.availability, { coordinator, harnesses }))
  const state = () => [p.log, p.snapshot, p.pointers, p.availability, beat].map(path =>
    existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : null)
  function call([cmd, ...args], key, expected) {
    const before = state()
    const out = spawnSync(process.execPath, [cli, cmd, dir, ...args],
      { encoding: 'utf8', env: key ? { TM_LEASE: key } : {} })
    for (const value of [key, token, currentLease(dir).token].filter(Boolean))
      assert.ok(!(out.stdout + out.stderr).includes(value), 'credential in CLI output')
    assert.equal(out.status, expected, cmd)
    if (expected || args[0] === 'status') assert.deepEqual(state(), before)
  }
  function refuse(key) {
    const before = state()
    for (const change of [add, start])
      assert.throws(() => changeTasks(dir, change, { token: key }), LeaseError)
    assert.throws(() => recordDiscovery(dir, run, { stories: [], token: key }), LeaseError)
    assert.deepEqual(state(), before)
  }
  function transfer() {
    const move = localAuthority(dir, { token, sessionId: 'a', deliver: () => false })
      .prepare({ id: 'move', from: 'A', to: 'B' })
    assert.equal(move.moveLease(move.offer, 'b'), 'committed')
    return currentLease(dir)
  }
  return { dir, token, install, state, transfer, refuse, call }
}

for (const flag of [undefined, null]) for (const cmd of commands) {
  test('C1 damaged transfer ' + flag + ' refuses ' + cmd.slice(0, cmd[0] === 'coordinate' ? 2 : 1).join(' '), t => {
    const f = setup(t)
    const pending = f.transfer()
    f.install({ ...pending, deliveryPending: flag })
    f.call(cmd, pending.token, 3)
  })
}

test('C1 invalid session matrix rejects partial, mixed and ineligible grants', t => {
  const f = setup(t)
  const g = currentLease(f.dir)
  const deny = (record, harnesses) => {
    f.install(record, harnesses)
    f.refuse(record.token)
  }
  for (const field of Object.keys(g)) {
    deny({ ...g, [field]: undefined })
    if (!['current', 'token'].includes(field)) deny({ current: 'A', token: g.token, [field]: g[field] })
  }
  for (const patch of [{ grantVersion: '2' }, { token: g.grantId }, { grantId: 'invalid' }, { sessionId: ' ' },
    { extra: true }, { recoveryOrigin: {} }, { custodySeal: null }, { pendingRecovery: null },
    ...[true, 0, '', 'false'].map(deliveryPending => ({ deliveryPending }))]) deny({ ...g, ...patch })
  for (const A of [null, { sessionId: 'other' }, { enabled: false }, { available: false }, { headroomPct: 0 }])
    deny(g, { A })
  deny(g, [])
  f.install(g, { A: { enabled: false } })
  f.call(['heartbeat'], g.token, 3)
  f.install({ ...g, current: undefined })
  f.call(['heartbeat'], g.token, 3)
})

test('C1 replay checks eligibility before returning a committed start or touching an existing beat', t => {
  const f = setup(t)
  f.call(commands[1], f.token, 0)
  f.install(currentLease(f.dir), { A: { sessionId: 'retired' } })
  f.call(commands[1], f.token, 3)
  f.call(['heartbeat'], f.token, 3)
  f.call(['coordinate', 'status'], f.token, 0)
})

test('C2 compatibility keeps plain, unfenced and custody policies separate', t => {
  const plain = setup(t, 'plain')
  for (const cmd of commands) plain.call(cmd, plain.token, 0)
  const free = setup(t, 'free')
  free.call(commands[0], null, 0)
  free.call(commands[1], null, 3)
  free.call(commands[2], null, 0)
  free.call(['heartbeat'], null, 1)
  free.install({ current: 'manual' })
  free.call(['heartbeat'], null, 0)
  for (const patch of [{ pendingRecovery: {} }, { custodySeal: 'broken' }, { token: 'tm-custody-v1/projected' }]) {
    const g = { current: 'A', token: plain.token, ...patch }
    plain.install(g)
    plain.refuse(g.token)
    plain.call(['heartbeat'], g.token, 3)
  }
})

test('C3 restart retains the pending fence, activates the recipient and excludes the old holder', async t => {
  const f = setup(t)
  const pending = f.transfer()
  for (const cmd of commands) f.call(cmd, pending.token, 3)
  let key
  assert.equal(await resumeDelivery(f.dir, (route, secret) => {
    key = secret
    return route.holder === 'B' && route.sessionId === 'b'
  }, pending.grantId), 'delivered')
  assert.ok(key && key !== f.token)
  for (const cmd of commands) {
    f.call(cmd, f.token, 3)
    f.call(cmd, key, 0)
  }
})
