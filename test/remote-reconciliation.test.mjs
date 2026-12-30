import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { coordinatorStatus, statePaths } from '../src/coordinator.mjs'
import { writeJsonAtomic } from '../src/atomic.mjs'
import { parseYamlSubset } from '../src/yaml-subset.mjs'
import { planProactiveCascade } from '../src/workflow-loader.mjs'

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8')
const modulePath = 'skills/turnmesh-remote-sdlc/reconcile.mjs'
const entry = () => import('../' + modulePath)
const target = { repo: 'a/project', story: 'TMR-260', pr: 261, base: 'a'.repeat(40), head: 'b'.repeat(40) }
const evidence = { source: 'host', presence: 'absent', remote: 'clear', local: 'clear' }
const decide = async (patch = {}) => (await entry()).reconcileRemote(target, request => ({ ...request, ...evidence, ...patch }))
const dirFor = t => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-presence-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('ambiguity control: status alone collapses missing and explicit absence', t => {
  const dir = dirFor(t)
  const before = coordinatorStatus(dir)
  writeJsonAtomic(statePaths(dir).availability, { coordinator: null })
  assert.deepEqual(coordinatorStatus(dir), before)
})

test('presence: require a positive declaration in the trusted store', async t => {
  const { readPresence } = await entry()
  const dir = dirFor(t)
  const file = statePaths(dir).availability
  assert.equal(readPresence(dir), 'unknown')
  for (const value of [{}, null, [], { coordinator: [] }, { coordinator: {} },
    { coordinator: false }, { coordinator: { current: 'a' } }, { coordinator: { token: 'dummy' } },
    { coordinator: null, pendingRecovery: {} }, { coordinator: null, fenced: true }]) {
    writeJsonAtomic(file, value)
    assert.equal(readPresence(dir), 'unknown')
  }
  for (const bytes of ['{', '{"coordinator":{"current":"a"},"coordinator":null}', Buffer.from([255])]) {
    writeFileSync(file, bytes)
    assert.equal(readPresence(dir), 'unknown')
  }
  writeJsonAtomic(file, { coordinator: null, harnesses: {} })
  assert.equal(readPresence(dir), 'absent')
  writeJsonAtomic(file, { coordinator: { current: 'a', token: 'dummy' } })
  assert.equal(readPresence(dir), 'present')
})

test('absence: host or direct owner confirmation resolves this step only', async () => {
  for (const source of ['host', 'owner']) {
    const r = await decide({ source, local: 'unknown' })
    assert.deepEqual(r, { ok: true, reason: 'confirmed_absent', operational: 'pending' })
  }
  assert.deepEqual(await decide(), { ok: true, reason: 'confirmed_absent', operational: 'pending' })
})

test('active: require live reconciliation and a verified lease, even with an owner statement', async () => {
  const live = { source: 'coordinator', presence: 'present', leaseVerified: true }
  assert.deepEqual(await decide(live), { ok: true, reason: 'reconciled', operational: 'verified' })
  for (const change of [{ source: 'owner' }, { source: 'host' }, { leaseVerified: false },
    { leaseVerified: undefined }, { local: 'unknown' }, { presence: 'absent' }]) {
    assert.equal((await decide({ ...live, ...change })).ok, false)
  }
})

test('binding: reject drift in each identity, invalid targets and incomplete responses', async () => {
  const { reconcileRemote } = await entry()
  for (const key of Object.keys(target)) {
    assert.equal((await decide({ [key]: key === 'pr' ? 262 : 'other' })).ok, false)
    assert.equal(reconcileRemote({ ...target, [key]: null }, q => ({ ...q, ...evidence })).ok, false)
  }
  for (const key of ['check', ...Object.keys(target), ...Object.keys(evidence)]) {
    assert.equal(reconcileRemote(target, q => {
      const r = { ...q, ...evidence }
      delete r[key]
      return r
    }).ok, false)
  }
})

test('replay: an earlier result cannot settle the same head twice', async () => {
  const { reconcileRemote } = await entry()
  let old
  assert.equal(reconcileRemote(target, q => (old = { ...q, ...evidence })).ok, true)
  assert.equal(reconcileRemote(target, () => old).ok, false)
  assert.equal((await decide({ presence: 'present' })).ok, false)
})

test('holds: missing reads, dubious authority, conflicting work or unknown remote checks', async () => {
  const { reconcileRemote } = await entry()
  for (const patch of [{ presence: 'unknown' }, { source: 'pr' }, { source: 'status' },
    { remote: 'unknown' }, { remote: 'conflict' }, { local: 'conflict' }, { local: 'reserved' },
    { leaseVerified: true }, { fenced: true }, { stale: true }, { coordinator: 'a' }]) {
    assert.equal((await decide(patch)).ok, false, JSON.stringify(patch))
  }
  for (const resolve of [null, () => null, () => [], () => ({}), () => { throw Error('private') }]) {
    const r = reconcileRemote(target, resolve)
    assert.equal(r.ok, false)
    assert.ok(!JSON.stringify(r).includes('private'))
  }
})

test('isolation: no writes or credential output, even on repeated checks', async t => {
  const { readPresence } = await entry()
  const dir = dirFor(t)
  const file = statePaths(dir).availability
  writeJsonAtomic(file, { coordinator: { current: 'a', token: 'private' } })
  const original = readFileSync(file)
  for (let i = 0; i < 2; i++) assert.equal(readPresence(dir), 'present')
  assert.deepEqual(readdirSync(dir), ['last-availability.json'])
  assert.deepEqual(readFileSync(file), original)
})

test('protocol: preserve review, reconciliation, landing and human gates in order', () => {
  const yaml = read('workflows/remote-sdlc.yaml')
  assert.ok(planProactiveCascade(yaml).ok)
  const nodes = new Map(parseYamlSubset(yaml).nodes.map(n => [n.id, n]))
  for (const [id, gate, needs] of [
    ['review', 'independent_review', ['ci']], ['reconcile_live', 'live_coordinator', ['review']],
    ['land_gate', 'existing_land_gate', ['review', 'reconcile_live']], ['merge', 'human_approval', ['land_gate']]
  ]) {
    assert.equal(nodes.get(id).gate, gate)
    assert.deepEqual(nodes.get(id).needs, needs)
  }
  assert.equal(nodes.get('reconcile_live').check, modulePath)
  assert.match(read('AGENTS.md'), /confirmed absence/i)
  assert.match(read('skills/turnmesh-remote-sdlc/SKILL.md'), /reconcileRemote/)
})
