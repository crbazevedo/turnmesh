import test from 'node:test'
import assert from 'node:assert/strict'
import { vaultChoice } from '../src/onboard-credentials.mjs'

const target = { account: 'a', reference: 'slot-a' }
const read = { ...target, operation: 'read', expires: 11, consent: true }
const save = { ...read, operation: 'save' }

test('C2 refusal, wrong account, stale decision and unsafe vault skip without fallback', async () => {
  let calls = 0
  const host = { check: () => ++calls, promptAndSave: () => ++calls }
  for (const choice of [null, 'pasted-value', { ...read, consent: false }, { ...read, account: 'b' },
    { ...read, reference: 'other' }, { ...read, expires: 10 }, save])
    assert.deepEqual(await vaultChoice(target, 'read', choice, host, 10), { next: 'skip-credentials' })
  assert.deepEqual(await vaultChoice(target, 'save', read, host, 10), { next: 'skip-credentials' })
  assert.deepEqual(await vaultChoice(target, 'read', read, null, 10), { next: 'skip-credentials' })
  assert.equal(calls, 0)
})

test('C2 separate private prompt, read check and sanitized vault failures', async () => {
  const seen = []
  const vault = { check: async item => { seen.push(['read', item]); return true },
    promptAndSave: async item => { seen.push(['save', item]); return true } }
  for (const choice of [save, read])
    assert.deepEqual(await vaultChoice(target, choice.operation, choice, vault, 10), { next: 'check-access' })
  assert.deepEqual(seen, [['save', target], ['read', target]])
  for (const check of [() => 'pasted-value', () => { throw Error('pasted-value') }, () => false])
    assert.deepEqual(await vaultChoice(target, 'read', read, { check }, 10), { next: 'skip-credentials' })
})
