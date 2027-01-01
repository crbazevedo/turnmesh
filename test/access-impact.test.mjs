import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { previewImpact } from '../src/access-impact.mjs'

const binding = { version: 1, enabled: true, participant: 'editor', provider: 'vendor',
  workspace: 'home', surface: 'assistant', session: 'private-session', actor: 'private-actor',
  instance: 'local', account: 'private-account', plan: 'private-plan', pool: 'private-pool',
  grant: 'private-grant', resource: 'draft', operation: 'edit', role: 'writer',
  direction: 'invoke', adapterVersion: '1' }
const terms = { scope: 'one', payee: 'private-payee', budget: 0, publishes: false }
function candidate(patch = {}) {
  const b = { ...binding, participant: 'backup', account: 'other', plan: 'second',
    pool: 'another', grant: 'different', ...patch }
  return { binding: b, terms, available: true, evidence: { ...b, verified: true,
    source: 'local', observedAt: 8, expiresAt: 20, cost: 'included' } }
}
const row = { kind: 'task', id: 'brief', caseId: 'friday', parent: null, owner: 'Ada',
  due: 13, nextCheck: 11, checkpoint: 'paragraph-2', effect: 'none', receipt: null,
  binding, terms, candidate: candidate() }
const loss = { kind: 'entitlement', key: binding.plan, account: binding.account, provider: 'vendor',
  workspace: 'home', channel: 'access', type: 'loss', source: 'private-notice',
  verified: true, sequence: 2, observedAt: 9, expiresAt: 20 }
const quota = { ...loss, kind: 'pool', key: binding.pool, account: null,
  channel: 'quota', type: 'quota', resetAt: 10 }
const revoke = { ...loss, kind: 'grant', key: binding.grant, channel: 'permission', type: 'revoked' }
const warning = { ...loss, channel: 'billing', type: 'warning' }
const restored = { ...loss, type: 'restored', sequence: 3, observedAt: 10 }
const view = (change = loss, work = [row], previous = [], now = 10) =>
  previewImpact({ change, work, previous, now })
const one = (patch, change) => view(change, [{ ...row, ...patch }]).items[0]

test('C1 stream boundaries distinguish a warning, an effective end and a recheck', () => {
  for (const type of ['grace', 'cancellation']) {
    const event = { ...loss, type, endsAt: 11 }
    assert.equal(view(event).change.state, type)
    assert.equal(view(event).change.endsAt, 11)
    assert.equal(view(event, [row], [], 11).change.state, 'loss')
    assert.equal(view({ ...event, endsAt: null }).status, 'invalid')
  }
  for (const e of [warning, loss, revoke, { ...loss, type: 'unknown' },
    { ...quota, type: 'outage', channel: 'service', resetAt: undefined }]) {
    const result = view(e)
    assert.equal(result.change.state, e.type)
    assert.equal(result.authorized, false)
    assert.deepEqual(result.effects, [])
  }
  assert.equal(one({}, warning).next, 'keep')
  assert.equal(view(quota).change.state, 'quota')
  assert.equal(view(quota).change.resetAt, 10)
})

test('C1 ordering and freshness hold even when the cursor has expired', () => {
  for (const patch of [{ source: ' ' }, { verified: false }, { sequence: '3' }, { key: '' },
    { observedAt: 11 }, { expiresAt: 10 }, { channel: 'billing', type: 'restored' },
    { kind: 'pool' }, { type: 'paid' }, { channel: 'permission', type: 'revoked' }]) {
    assert.deepEqual(view({ ...loss, ...patch }).items, [])
  }
  for (const older of [loss, { ...loss, sequence: 1 }, { ...loss, sequence: 3, observedAt: 8 }])
    assert.equal(view(older, [row], [{ ...loss, expiresAt: 10 }]).status, 'out-of-order')
  assert.equal(view(restored, [row], [loss, loss]).status, 'invalid')
  assert.equal(view(restored, [row], [{ ...revoke, expiresAt: 10 }]).items[0].signals
    .some(s => s.state === 'unknown'), true)
})

test('C1 pool and account isolation follow the actual dependency', () => {
  const other = changes => ({ ...row, binding: { ...binding, ...changes } })
  const rows = [row, other({ account: 'other' }), other({ workspace: 'work' }),
    other({ provider: 'second' }), other({ plan: 'other', pool: 'second' })]
  assert.equal(view(loss, rows).items.length, 1)
  assert.equal(view(quota, rows).items.length, 2)
  assert.equal(view(revoke, [other({ grant: 'another' })]).items.length, 0)
})

test('C2 current commitments keep their case, owner, checkpoint, receipt and timing', () => {
  const work = ['task', 'schedule', 'delegation', 'review'].map((kind, i) =>
    ({ ...row, id: String(i), kind, parent: i ? '0' : null, worker: 'author' }))
  const before = structuredClone(work)
  const result = view(loss, work)
  assert.deepEqual(work, before)
  assert.equal(result.items.length, 4)
  for (const [i, item] of result.items.entries())
    for (const k of ['id', 'kind', 'parent', 'caseId', 'owner', 'checkpoint', 'due', 'nextCheck', 'receipt'])
      assert.equal(item[k], work[i][k])
  assert.doesNotMatch(JSON.stringify(result), /private-/)
})

test('C2 delivery fences precede every continuation, including after a late receipt', () => {
  for (const [effect, receipt, next] of [['unknown', 'op1', 'reconcile'], ['none', 'op1', 'reconcile'],
    [undefined, null, 'reconcile'], ['confirmed', null, 'reconcile'], ['confirmed', 'op1', 'verify']]) {
    for (const notice of [loss, warning, restored]) {
      const item = one({ effect, receipt }, notice)
      assert.equal(item.next, next)
      assert.equal(item.receipt, receipt)
      assert.deepEqual(item.options, [])
    }
  }
})

test('C2 compatible alternatives depend on verified operation and capacity', () => {
  const options = patch => one(patch).options
  const fallback = ['wait', 'owner-brief']
  assert.deepEqual(options({}), [...fallback, 'consider'])
  for (const patch of [{ enabled: false }, { participant: 'editor' }, { role: 'wrong' },
    { workspace: 'elsewhere' }, { direction: 'manual' }, { resource: 'other' }, { operation: 'send' },
    { account: binding.account, plan: binding.plan }])
    assert.deepEqual(options({ candidate: candidate(patch) }), fallback)
  for (const patch of [{ expiresAt: 10 }, { adapterVersion: '2' }, { cost: 'metered' }])
    assert.deepEqual(options({ candidate: { ...candidate(), evidence: { ...candidate().evidence, ...patch } } }), fallback)
  assert.deepEqual(options({ candidate: { ...candidate(), available: false } }), fallback)
  assert.deepEqual(options({ kind: 'review', worker: 'backup' }), fallback)
  assert.deepEqual(options({ candidate: candidate({ participant: 'peer', provider: 'alt' }) }), options({}))
})

test('C3 changed terms require a new decision and never grant publication rights', () => {
  const c = { ...candidate(), terms: { scope: 'all', payee: 'other', budget: 5, publishes: true } }
  const item = one({ candidate: c })
  assert.deepEqual(item.replacement, { participant: 'backup', decision: 'required',
    changes: ['account', 'scope', 'payee', 'budget', 'publication'] })
  assert.equal(one({ candidate: candidate({ account: binding.account }) }).replacement.decision, 'required')
})

test('C3 independent holds survive renewal, even for a backup on a shared pool', () => {
  const work = [{ ...row, candidate: candidate({ pool: binding.pool }) }]
  for (const change of [warning, restored]) {
    const [item] = view(change, work, [loss, quota, revoke]).items
    assert.ok(item.signals.some(s => s.state === 'revoked'))
    assert.ok(item.signals.some(s => s.state === 'quota'))
    assert.deepEqual(item.options, ['wait', 'owner-brief'])
  }
})

test('C3 restoration after reassignment cannot reclaim or replay work', () => {
  const reassigned = { ...row, owner: 'new', binding: candidate().binding }
  const result = view(restored, [row, reassigned], [loss])
  assert.deepEqual(result.items.map(i => [i.owner, i.next, i.options]), [['Ada', 'recheck', []]])
  assert.equal(result.authorized, false)
  assert.deepEqual(result.effects, [])
})

test('C3 offline example shows two outstanding results and preserves the uncertain send', () => {
  const path = fileURLToPath(new URL('../examples/access-impact.mjs', import.meta.url))
  const runs = JSON.parse(execFileSync(process.execPath, [path], { encoding: 'utf8' }))
  assert.deepEqual(runs.map(r => r.items.map(i => i.next)),
    [['keep', 'reconcile'], ['compare', 'reconcile'], ['recheck', 'reconcile']])
})

test('C2 a second provider has its own capacity and needs fresh evidence after recovery', () => {
  const other = { ...quota, provider: 'alt', key: 'another' }
  const work = [{ ...row, candidate: candidate({ provider: 'alt' }) }]
  const pick = signal => view(loss, work, [signal]).items[0].replacement
  assert.equal(pick(other), null)
  const recovered = { ...other, type: 'restored', resetAt: undefined }
  assert.equal(pick(recovered), null)
  assert.equal(pick({ ...recovered, observedAt: 8 }).participant, 'backup')
  assert.equal(pick({ ...other, workspace: 'separate' }).participant, 'backup')
  assert.deepEqual(one({ receipt: undefined, effect: 'confirmed' }).options, [])
  assert.equal(one({ candidate: null }).replacement, null)
})

test('C3 a provider outage stays visible alongside a future end and a billing notice', () => {
  const outage = { ...loss, type: 'outage', channel: 'service' }
  const term = { ...loss, type: 'cancellation', endsAt: 11 }
  const observations = [outage, term]
  const before = structuredClone(observations)
  const item = view(warning, [row], observations).items[0]
  assert.deepEqual(item.signals.map(s => s.state), ['outage', 'cancellation', 'warning'])
  assert.equal(item.signals[1].endsAt, 11)
  assert.equal(item.next, 'compare')
  assert.deepEqual(observations, before)
})

test('C2 a delegated review cannot return to the worker or bypass a missing author', () => {
  for (const kind of ['task', 'delegation', 'schedule', 'review']) {
    const review = { role: 'review', operation: 'inspect' }
    const patch = { kind, binding: { ...binding, ...review }, candidate: candidate(review) }
    assert.equal(one({ ...patch, worker: 'backup' }).replacement, null)
    assert.equal(one(patch).replacement, null)
    assert.equal(one({ ...patch, worker: 'author' }).replacement.participant, 'backup')
  }
})

test('C1 expired billing context cannot veto a fresh operation or undo recovery', () => {
  const expired = { ...warning, expiresAt: 10 }
  const [item] = view(restored, [row], [expired, loss]).items
  assert.equal(item.signals.find(s => s.channel === 'billing').state, 'unknown')
  assert.equal(item.next, 'recheck')
  const other = { ...expired, key: 'second', account: 'other' }
  assert.equal(view(loss, [row], [other]).items[0].replacement?.participant, 'backup')
  const expiredAccess = { ...other, channel: 'access', type: 'loss' }
  assert.equal(view(loss, [row], [expiredAccess]).items[0].replacement, null)
})
