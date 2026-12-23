import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateHarnessBudget, resolveModelPolicy } from '../src/budget.mjs'
import { selectHarness } from '../src/router.mjs'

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
