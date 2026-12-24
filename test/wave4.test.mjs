import test from 'node:test'
import assert from 'node:assert/strict'
import { OUTER_LOOP_FSMS, resolveNodeDispatchEnvelope } from '../src/loop-fsm.mjs'
import { summarizeQaResults } from '../src/qa.mjs'
import { computeWaveDigest } from '../src/retro.mjs'

test('resolveNodeDispatchEnvelope binds archetype and experts into grounded prompt (TM-118)', () => {
  const node = OUTER_LOOP_FSMS.proactive_horizon.nodes.find((n) => n.id === 'research_horizon')
  const env = resolveNodeDispatchEnvelope(node, { project: 'turnmesh' })
  assert.equal(env.archetype, 'product_manager')
  assert.deepEqual(env.experts, ['product_designer', 'ux_researcher'])
  assert.match(env.prompt, /Product Manager/)
  assert.match(env.prompt, /Product Designer/)
  assert.match(env.prompt, /UX Researcher/)
  assert.throws(() => resolveNodeDispatchEnvelope({ id: 'preflight', kind: 'deterministic' }))
})

test('summarizeQaResults computes pass rate and deduplicates failure digests (TM-116)', () => {
  const summary = summarizeQaResults([
    { ok: true, scenarioId: 's1' },
    { ok: false, scenarioId: 's2', failedStep: 1, error: 'timeout', digest: 'abc' },
    { ok: false, scenarioId: 's2', failedStep: 1, error: 'timeout', digest: 'abc' }
  ])
  assert.equal(summary.total, 3)
  assert.equal(summary.passed, 1)
  assert.equal(summary.failed, 2)
  assert.equal(summary.uniqueDigests, 1)
  assert.equal(summary.digests[0].count, 2)
})

test('computeWaveDigest reports completion pct, bugs, and bottlenecks (TM-117)', () => {
  const d = computeWaveDigest({
    stories: [
      { id: 'TM-1', status: 'concluida' },
      { id: 'TM-2', status: 'pronta', dependsOn: ['BUG-1'] },
      { id: 'BUG-1', status: 'em_curso', taskType: 'bug' }
    ]
  }, { label: 'Wave 4', now: '2026-12-24T01:49:00Z' })
  assert.equal(d.completionPct, 33)
  assert.equal(d.bugsTotal, 1)
  assert.deepEqual(d.bottlenecks, ['TM-2'])
  assert.match(d.markdown, /Wave 4/)
})
