import test from 'node:test'
import assert from 'node:assert/strict'
import { AGENT_ARCHETYPES, listCatalog, matchTaskToAgents, SPECIALIST_EXPERTS } from '../src/archetypes.mjs'

test('catalog includes all requested engineering, design, data, AI/ML roles and deep experts', () => {
  const roleIds = new Set(AGENT_ARCHETYPES.map((a) => a.id))
  for (const required of [
    'frontend_engineer',
    'ui_designer',
    'ux_researcher',
    'product_designer',
    'data_engineer',
    'data_scientist',
    'ai_engineer',
    'ml_engineer',
    'backend_engineer'
  ]) {
    assert.equal(roleIds.has(required), true, `missing archetype ${required}`)
  }

  const expertIds = new Set(SPECIALIST_EXPERTS.map((e) => e.id))
  assert.equal(expertIds.has('expert_event_sourcing'), true)
  assert.equal(expertIds.has('expert_event_driven'), true)
  assert.equal(expertIds.has('expert_distributed_systems'), true)
  assert.equal(expertIds.has('expert_sre_performance'), true)
  assert.equal(expertIds.has('expert_data_governance'), true)
  assert.equal(listCatalog().archetypes.length, AGENT_ARCHETYPES.length)
})

test('matchTaskToAgents matches frontend/UI tasks and attaches event-sourcing/event-driven experts', () => {
  const m1 = matchTaskToAgents({
    title: 'Design cinematic dark mesh UI layout with animation',
    tags: ['ui', 'mesh', 'animation']
  })
  assert.equal(m1.archetype.id, 'ui_designer')
  assert.ok(m1.score > 0)
  assert.equal(m1.catalogVersion, '1.2.0')

  const m2 = matchTaskToAgents({
    title: 'Harden event sourcing replay projection and reactive SSE stream backpressure',
    tags: ['event-sourcing', 'event-driven', 'backend']
  })
  assert.equal(m2.archetype.id, 'backend_engineer')
  const expIds = m2.experts.map((e) => e.id)
  assert.ok(expIds.includes('expert_event_sourcing'))
  assert.ok(expIds.includes('expert_event_driven'))
  assert.ok(m2.skills.includes('turnmesh-rca'))

  const m3 = matchTaskToAgents({
    title: 'Build KPI throughput and ETA analytics metrics dashboard',
    tags: ['stats', 'analytics', 'kpi', 'metrics']
  })
  assert.equal(m3.archetype.id, 'data_scientist')

  // Claude review regressions: no substring false positive (collab-test != ab-test), no project-name leak
  const m4 = matchTaskToAgents({
    title: 'Run collab-test for release',
    project: 'live'
  })
  assert.notEqual(m4.archetype.id, 'ai_engineer')
  assert.notEqual(m4.archetype.id, 'data_scientist')
})

test('planTick attaches deterministic archetypeMatch metadata on task_dispatched', async () => {
  const { planTick } = await import('../src/scheduler.mjs')
  const state = {
    tasks: [
      { id: 't-es', title: 'Audit event-sourcing replay projection', status: 'pronta', kind: 'code', effort: 'S', tags: ['event-sourcing'] }
    ],
    stats: {}
  }
  const env = { now: Date.now(), budgets: { antigravity: { available: true, chunkPolicy: 'L' } } }
  const cfg = { wip: 2, harnesses: ['antigravity'], capacity: { antigravity: 2 } }
  const tick = planTick(state, cfg, env)
  const disp = tick.emitted.find((e) => e.type === 'task_dispatched')
  assert.ok(disp && disp.archetypeMatch)
  assert.equal(disp.archetypeMatch.catalogVersion, '1.2.0')
  assert.ok(disp.archetypeMatch.expertIds.includes('expert_event_sourcing'))

  // Persisted archetypeMatch is preserved verbatim (never recomputed)
  const custom = { archetypeId: 'custom_role', expertIds: [], skills: ['trace-debug', 'recoturn-rca'], tools: [], score: 99, catalogVersion: '1.1.0' }
  const tick2 = planTick({ tasks: [{ ...state.tasks[0], archetypeMatch: custom }], stats: {} }, cfg, env)
  assert.deepEqual(tick2.emitted.find((e) => e.type === 'task_dispatched').archetypeMatch, custom)
})
