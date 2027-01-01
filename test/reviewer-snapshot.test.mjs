import test from 'node:test'
import assert from 'node:assert/strict'
import { checkReviewConfig, reviewersNow } from '../src/external-review.mjs'

for (const id of ['openrouter', 'github']) {
  const read = (extra, inputs = {}) => {
    const config = checkReviewConfig({ [id]: {
      enabled: true, models: ['sample/fixture:free'], allowPrivateRepos: ['private/project'],
      privateData: 'private', ...extra
    } })
    return reviewersNow({ config, now: 1000, hasKey: true, ...inputs }).find(r => r.id === id)
  }
  test('C1 ' + id + ' keeps explicit limits without filling in missing fields', () => {
    const base = read({})
    assert.equal(base.available, true)
    for (const patch of [{ roles: [] }, { roles: ['review'] }, { capacity: 0 },
      { capacity: 2 }, { promoCredits: true }, { promoCredits: false }]) {
      assert.deepEqual(read(patch), { ...base, ...patch })
    }
    assert.equal(read({ available: false }).available, false)
    assert.equal(read({ available: false }).reason, 'unavailable')
    assert.deepEqual(read({ roles: [{ privateData: 'private' }] }).roles, [])
    assert.equal(read({ capacity: '1' }).capacity, 0)
    assert.equal(read({ promoCredits: null }).promoCredits, true)
  })

  test('C2 and C3 ' + id + ' exposes no extra configuration and retains stronger exclusions', () => {
    const base = read({})
    assert.deepEqual(Object.keys(base).sort(), ['available', 'dailyLimit', 'id', 'model', 'reason', 'usedToday'])
    assert.doesNotMatch(JSON.stringify(base), /private/)
    for (const available of [true, false]) {
      const off = read({ available, enabled: false })
      assert.equal(off.reason, 'disabled')
      assert.equal(off.available, false)
      const events = [{ type: 'external_review_requested', at: new Date(900).toISOString(), reviewer: id }]
      const spent = read({ available, capacity: 2, dailyLimit: 1 }, { events })
      assert.equal(spent.reason, 'daily_limit')
      assert.equal(spent.usedToday, 1)
      assert.equal(spent.available, false)
      if (id === 'openrouter') assert.equal(read({ available }, { hasKey: false }).reason, 'no_key')
    }
  })
}
