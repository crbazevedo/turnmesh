import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateHarnessBudget, resolveModelPolicy } from '../src/budget.mjs'
import { scoreHarness, selectHarness } from '../src/router.mjs'
import { planTick } from '../src/scheduler.mjs'

test('resolveModelPolicy scales model & reasoningEffort with quota pressure', () => {
  const low = resolveModelPolicy({ effort: 'L', kind: 'code' }, { harness: 'claude', chunkPolicy: 'L' })
  assert.equal(low.model, 'opus-5-6')
  assert.equal(low.reasoningEffort, 'high')

  const mid = resolveModelPolicy({ effort: 'L', kind: 'code' }, { harness: 'claude', chunkPolicy: 'M' })
  assert.equal(mid.model, 'sonnet-5-6')
  assert.equal(mid.reasoningEffort, 'medium')

  const high = resolveModelPolicy({ effort: 'S', kind: 'code' }, { harness: 'claude', chunkPolicy: 'S' })
  assert.equal(high.model, 'haiku-5-5')
  assert.equal(high.reasoningEffort, 'low')
})

test('evaluateHarnessBudget preserves freeCredits without fabricating balances', () => {
  const b = evaluateHarnessBudget({
    harness: 'grok',
    samples: null,
    freeCredits: { active: true, models: ['gpt-6.3-astra', 'claude-opus-5-6'] }
  })
  assert.equal(b.measured, false)
  assert.equal(b.freeCredits.active, true)
  assert.equal(b.freeCredits.measured, false)
  assert.equal(b.freeCredits.reserveForFallback, true)
})

test('selectHarness reserves promo third-party credits on S/M tasks when another coding harness is open', () => {
  const budgets = {
    antigravity: { available: true, chunkPolicy: 'L', window5h: { estimatedPct: 20 } },
    grok: {
      available: true,
      chunkPolicy: 'L',
      window5h: { estimatedPct: 20 },
      freeCredits: { active: true, models: ['gpt-6.3-astra'], reserveForFallback: true }
    }
  }
  const smallPick = selectHarness(
    { kind: 'code', effort: 'S' },
    ['grok', 'antigravity'],
    { budgets, stats: {}, used: {}, capacities: { grok: 1, antigravity: 1 } }
  )
  assert.equal(smallPick.harness, 'antigravity')
  assert.equal(smallPick.modelPolicy.model, 'flash_lite')

  const outagePick = selectHarness(
    { kind: 'review', effort: 'L' },
    ['grok', 'antigravity'],
    {
      budgets: { ...budgets, antigravity: { available: false, chunkPolicy: 'none' } },
      stats: {},
      used: {},
      capacities: { grok: 1, antigravity: 1 }
    }
  )
  assert.equal(outagePick.harness, 'grok')
  assert.equal(outagePick.modelPolicy.model, 'gpt-6.3-astra')
  assert.equal(outagePick.modelPolicy.usingFreeCredits, true)
})

test('a harness marked unavailable stays so until a reset time that has really passed', () => {
  const now = Date.parse('2026-12-24T01:00:00Z')
  const read = (until, samples = null) => {
    const b = evaluateHarnessBudget({ harness: 'grok', now, samples, availability: { available: false, until } })
    return [b.available, b.chunkPolicy, b.etaToAvailableMin, b.resetAt]
  }
  for (const until of ['3pm', 'soon', 'Dec 25 15:00', {}, null, undefined, '', NaN, 0, 3600, Infinity]) {
    assert.deepEqual(read(until), [false, 'none', null, null], String(until))
    assert.deepEqual(read(until, []), [false, 'none', null, null], `${until}, measured`)
  }
  const later = '2026-12-24T01:30:00.000Z'
  assert.deepEqual(read(later), [false, 'none', 30, later])
  assert.deepEqual(read(Date.parse(later)), [false, 'none', 30, later], 'epoch milliseconds')
  assert.deepEqual(read(Date.parse(later) / 1000), [false, 'none', 30, later], 'epoch seconds')
  assert.deepEqual(read('2026-12-24T00:59:00Z').slice(0, 3), [true, 'M', 0])
  assert.equal(evaluateHarnessBudget({ harness: 'grok', now, availability: { available: true, until: 'soon' } }).available, true)
})

test('free credits count only for the model actually chosen', () => {
  const pick = (chunkPolicy, models, task = { kind: 'review', effort: 'S' }) => {
    const p = resolveModelPolicy(task, { harness: 'grok', chunkPolicy, freeCredits: { active: true, models } })
    return [p.model, p.tier, p.usingFreeCredits]
  }
  assert.deepEqual(pick('S', ['gpt-6.3-astra']), ['gpt-6.3-astra', 'promo_fallback', true])
  for (const models of [['other'], [], undefined]) assert.deepEqual(pick('S', models), ['default', 'S', false])
  for (const chunkPolicy of ['M', 'L']) assert.deepEqual([pick(chunkPolicy, ['gpt-6.3-astra'])[2], pick(chunkPolicy, ['other'])[2]], [true, false])
  assert.deepEqual(pick('S', ['default']), ['default', 'S', true])
  const score = (freeCredits) => scoreHarness({ kind: 'code', effort: 'S' }, 'grok', { budget: { available: true, chunkPolicy: 'L', freeCredits } })
  assert.equal(score({ active: true, models: ['other'] }), score(null), 'credits it cannot use are not worth saving')
  assert.ok(score({ active: true, models: ['gpt-6.3-astra'] }) < score(null))
  const code = { kind: 'code', effort: 'L' }
  assert.deepEqual(pick('M', ['gpt-6.3-astra'], code), ['grok-4.7', 'M', false], 'the credits cover the model it was downgraded from')
  assert.deepEqual(pick('M', ['grok-4.7'], code), ['grok-4.7', 'M', true])
})

test('an outage already known without a reset time is not given one', () => {
  const now = Date.parse('2026-12-24T01:00:00Z')
  const until = (known) => planTick(
    { tasks: [{ id: 'T1', kind: 'code', status: 'falhou', harness: 'grok', block: 'HTTP 429' }] },
    { harnesses: ['grok'] }, { now, budgets: { grok: known } }
  ).emitted.find((e) => e.type === 'harness_unavailable').until
  assert.equal(until({ available: false, resetAt: null }), null)
  assert.equal(until({ available: false, resetAt: '2026-12-27T18:00:00.000Z' }), '2026-12-27T18:00:00.000Z')
  assert.equal(until({ available: true }), '2026-12-24T01:15:00.000Z', 'a new outage gets a cooldown')
})
