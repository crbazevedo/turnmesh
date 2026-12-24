import test from 'node:test'
import assert from 'node:assert/strict'
import { auditOuterLoops, OUTER_LOOP_FSMS, stepLoopFsm, validateLoopFsm } from '../src/loop-fsm.mjs'

test('all 6 outer-loop FSMs (including self_reflection) validate cleanly', () => {
  assert.ok(OUTER_LOOP_FSMS.self_reflection)
  assert.equal(Object.keys(OUTER_LOOP_FSMS).length, 6)
  for (const fsm of Object.values(OUTER_LOOP_FSMS)) {
    const res = validateLoopFsm(fsm)
    assert.equal(res.ok, true, `${fsm.id}: ${res.errors.join(', ')}`)
  }
  const bad = validateLoopFsm({ id: 'bad', initial: 'missing', nodes: [{ id: 'a', kind: 'magic' }] })
  assert.equal(bad.ok, false)
  assert.equal(bad.errors.length, 2)
})

test('stepLoopFsm advances deterministically across deterministic and agentic nodes', () => {
  const s1 = stepLoopFsm(OUTER_LOOP_FSMS.job_shop, { currentNode: 'preflight', outcome: 'fail' })
  assert.equal(s1.to, 'recover_infra')
  assert.equal(s1.kind, 'deterministic')

  const s2 = stepLoopFsm(OUTER_LOOP_FSMS.job_shop, { currentNode: 'execute_wave', outcome: 'ok' })
  assert.equal(s2.to, 'verify_ci')
  assert.equal(s2.kind, 'agentic')
  assert.equal(s2.traceEntry.skill, 'turnmesh')
})

test('auditOuterLoops detects passive heartbeats, silent edits, monopoly, stale pointers, and untracked CI', () => {
  const now = Date.parse('2026-12-24T01:00:00Z')
  const clean = auditOuterLoops({
    recentTicks: [{ ranLoopPolicy: true }],
    edits: [{ hasActivePointer: true }],
    dispatches: [{ harness: 'antigravity' }, { harness: 'claude' }, { harness: 'grok' }],
    pointers: [{ id: 'a', status: 'em_curso', updatedAt: new Date(now - 60_000).toISOString() }],
    ciFailures: [],
    now
  })
  assert.equal(clean.ok, true)
  assert.equal(clean.findingCount, 0)

  const dirty = auditOuterLoops({
    recentTicks: [{ ranLoopPolicy: false }, { ranLoopPolicy: false }],
    edits: [{ hasActivePointer: false }],
    dispatches: [{ harness: 'antigravity' }, { harness: 'antigravity' }, { harness: 'antigravity' }],
    eligibleHarnessCount: 3,
    pointers: [{ id: 'old-1', status: 'em_curso', updatedAt: new Date(now - 9_000_000).toISOString() }],
    ciFailures: [{ runId: 'r1' }],
    now
  })
  assert.equal(dirty.ok, false)
  assert.equal(dirty.findingCount, 5)
  const ids = dirty.findings.map((f) => f.id)
  assert.ok(ids.includes('SELF-HEARTBEAT-DRIFT'))
  assert.ok(ids.includes('SELF-SILENT-EDIT'))
  assert.ok(ids.includes('SELF-HARNESS-MONOPOLY'))
  assert.ok(ids.includes('SELF-STALE-POINTER'))
  assert.ok(ids.includes('SELF-UNTRACKED-CI'))
})

test('a task started again a minute ago is not a stale pointer', () => {
  const now = Date.parse('2026-12-24T01:00:00Z')
  const old = { id: 'T1', status: 'em_curso', updatedAt: new Date(now - 10_000_000).toISOString() }
  const audit = (pointer) => auditOuterLoops({ pointers: [pointer], now }).findings.map((f) => f.id)
  assert.deepEqual(audit(old), ['SELF-STALE-POINTER'])
  assert.deepEqual(audit({ ...old, started_at: new Date(now - 60_000).toISOString() }), [])
  assert.deepEqual(audit({ id: 'T1', status: 'em_curso' }), [], 'no date, nothing measured')
})

test('one harness getting all the work is a finding only when the eligible ones were counted', () => {
  const dispatches = Array(4).fill({ harness: 'claude' })
  const audit = (input) => auditOuterLoops({ dispatches, ...input }).findings.map((f) => f.title)
  for (const input of [{}, { eligibleHarnessCount: null }, { eligibleHarnessCount: 1 }, { eligibleHarnessCount: 'unknown' }]) {
    assert.deepEqual(audit(input), [], JSON.stringify(input))
  }
  assert.match(audit({ eligibleHarnessCount: 3 })[0], /3 harnesses eligible/)
})

test('stepLoopFsm fails closed on pending/unknown outcomes and enforces maxVisits', () => {
  const held = stepLoopFsm(OUTER_LOOP_FSMS.job_shop, { currentNode: 'execute_wave', outcome: 'pending' })
  assert.equal(held.to, 'execute_wave')

  const unhandled = stepLoopFsm(OUTER_LOOP_FSMS.job_shop, { currentNode: 'merge_and_close', outcome: 'fail' })
  assert.equal(unhandled.to, 'failed')

  assert.throws(() => stepLoopFsm(OUTER_LOOP_FSMS.job_shop, { currentNode: 'preflight', outcome: 'typo' }), /Invalid FSM outcome/)

  const loopOut = stepLoopFsm(OUTER_LOOP_FSMS.job_shop, { currentNode: 'preflight', outcome: 'fail', visits: { preflight: 3 } })
  assert.equal(loopOut.to, 'escalate_rca')
  assert.equal(loopOut.reason, 'max_visits_exceeded')
})

test('buildSemanticReflectionPrompt builds grounded prompt across all evidence sources', async () => {
  const { buildSemanticReflectionPrompt, SEMANTIC_REFLECTION_SOURCES } = await import('../src/loop-fsm.mjs')
  assert.ok(SEMANTIC_REFLECTION_SOURCES.includes('user_prompts'))
  assert.ok(SEMANTIC_REFLECTION_SOURCES.includes('session_transcripts'))
  const prompt = buildSemanticReflectionPrompt({
    userPrompts: ['Never block on technical questions'],
    specsSummary: 'OV-01 blocked on turnNonce',
    observedEvents: [{ type: 'task_dispatched', harness: 'claude' }]
  })
  assert.match(prompt, /DECLARED USER INTENT/)
  assert.match(prompt, /OBSERVED OUTER-LOOP EVENTS/)
  assert.throws(() => buildSemanticReflectionPrompt({ userPrompts: [] }), /non-empty userPrompts/)
})

test('workflows/outer-loops.yaml loads cleanly with zero deps and matches OUTER_LOOP_FSMS', async () => {
  const { loadOuterLoopFsms } = await import('../src/workflow-loader.mjs')
  const { fileURLToPath } = await import('node:url')
  const yamlPath = fileURLToPath(new URL('../workflows/outer-loops.yaml', import.meta.url))
  const loaded = loadOuterLoopFsms(yamlPath)
  assert.deepEqual(Object.keys(loaded).sort(), Object.keys(OUTER_LOOP_FSMS).sort())
  for (const [id, fsm] of Object.entries(OUTER_LOOP_FSMS)) {
    assert.equal(loaded[id].initial, fsm.initial)
    assert.equal(loaded[id].intervalSec, fsm.intervalSec)
    assert.equal(loaded[id].nodes.length, fsm.nodes.length)
  }
})

test('resolveOuterLoopFsms supports YAML dual-run parity and safe compiled fallback (TM-094)', async () => {
  const { resolveOuterLoopFsms } = await import('../src/loop-fsm.mjs')
  const { loadOuterLoopFsms } = await import('../src/workflow-loader.mjs')
  const { fileURLToPath } = await import('node:url')
  const yamlPath = fileURLToPath(new URL('../workflows/outer-loops.yaml', import.meta.url))
  const ok = resolveOuterLoopFsms({ yamlPath, loadFn: loadOuterLoopFsms })
  assert.equal(ok.source, 'yaml')
  assert.equal(Object.keys(ok.fsms).length, 6)

  const fb = resolveOuterLoopFsms({ yamlPath: '/nonexistent/outer-loops.yaml', loadFn: loadOuterLoopFsms })
  assert.equal(fb.source, 'fallback')
  assert.deepEqual(Object.keys(fb.fsms).sort(), Object.keys(OUTER_LOOP_FSMS).sort())
})

test('planProactiveCascade validates workflows/proactive-cascade.yaml and rejects cycles/missing deps (TM-101)', async () => {
  const { planProactiveCascade } = await import('../src/workflow-loader.mjs')
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const yaml = readFileSync(fileURLToPath(new URL('../workflows/proactive-cascade.yaml', import.meta.url)), 'utf8')
  const ok = planProactiveCascade(yaml)
  assert.equal(ok.ok, true)
  assert.equal(ok.order.length, 9)
  assert.equal(ok.waves.length, 9)

  const cyc = planProactiveCascade('nodes:\n  - id: a\n    kind: deterministic\n    needs: [b]\n  - id: b\n    kind: agentic\n    needs: [a]\n')
  assert.equal(cyc.ok, false)
  assert.equal(cyc.code, 'CYCLE')

  const miss = planProactiveCascade('nodes:\n  - id: a\n    kind: deterministic\n    needs: [ghost]\n')
  assert.equal(miss.ok, false)
  assert.equal(miss.code, 'MISSING_DEP')
})

/** Runs a job_shop step by step from `preflight` and returns the last transition. */
function play(outcomes) {
  let state = { to: 'preflight', visits: {} }
  for (const outcome of outcomes) state = stepLoopFsm(OUTER_LOOP_FSMS.job_shop, { currentNode: state.to, outcome, visits: state.visits })
  return state
}

test('waiting any number of times is not an attempt', () => {
  const waits = Array(50).fill('pending')
  const held = play(waits)
  assert.deepEqual([held.to, held.visits.preflight, held.traceEntry.visitCount], ['preflight', 0, 0])

  const done = play([...waits, 'ok'])
  assert.deepEqual([done.to, done.reason, done.visits.preflight], ['derive_state', 'ok', 1])
  assert.equal(play([...waits, 'fail', ...waits, 'ok', ...waits, 'ok']).to, 'derive_state', 'waits between attempts do not count either')
})

test('a step that keeps failing still reaches its limit, with or without waits', () => {
  // Each round fails preflight and then repairs it. recover_infra allows two repairs.
  const round = ['fail', 'ok']
  for (const wait of [[], ['pending', 'pending', 'pending']]) {
    const spaced = [...round, ...round, ...round].flatMap((outcome) => [...wait, outcome])
    const end = play(spaced)
    assert.deepEqual([end.from, end.to, end.reason], ['recover_infra', 'escalate_rca', 'max_visits_exceeded'])
  }
  const own = stepLoopFsm(OUTER_LOOP_FSMS.job_shop, { currentNode: 'preflight', outcome: 'fail', visits: play(['pending', 'fail', 'ok', 'fail', 'ok', 'fail']).visits })
  assert.deepEqual([own.to, own.reason], ['escalate_rca', 'max_visits_exceeded'])
})
