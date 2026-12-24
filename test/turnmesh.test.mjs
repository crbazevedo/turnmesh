import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { enrichedEnv } from '../src/adapters.mjs'
import { evaluateHarnessBudget } from '../src/budget.mjs'
import { planAdaptiveChunks } from '../src/chunker.mjs'
import { evaluateEvents } from '../src/eval.mjs'
import { appendEvent, projectState, readEvents } from '../src/events.mjs'
import { addFailureMode, diagnoseSymptom, TOPOLOGY } from '../src/rca.mjs'
import { selectHarness } from '../src/router.mjs'
import { runLoop } from '../src/runner.mjs'
import { planTick } from '../src/scheduler.mjs'
import { backoffMs, classifyFailure } from '../src/triage.mjs'
import { createWorktree, releaseWorktree } from '../src/worktree.mjs'

test('event sourcing projects state and supports time-travel replay', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-ev-'))
  const log = join(dir, 'events.jsonl')
  try {
    appendEvent(log, { type: 'task_added', task: { id: 't1', title: 'A', kind: 'review', harness: 'claude' } })
    appendEvent(log, { type: 'task_dispatched', taskId: 't1', harness: 'claude' })
    appendEvent(log, { type: 'task_completed', taskId: 't1', latencyMs: 1000, tokens: 500 })

    const at1 = projectState(readEvents(log, { upToSeq: 1 }))
    const final = projectState(readEvents(log))
    assert.equal(at1.tasks[0].status, 'pronta')
    assert.equal(final.tasks[0].status, 'concluida')
    assert.equal(final.stats['claude:review'].done, 1)
    assert.equal(final.stats['claude:review'].totalTokens, 500)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('budget never invents a percentage for an unmeasured harness', () => {
  const b = evaluateHarnessBudget({ harness: 'grok', samples: null, availability: { available: true } })
  assert.equal(b.measured, false)
  assert.equal(b.window5h.estimatedPct, null)
  assert.equal(b.window5h.timeToOutageMin, null)
  assert.equal(b.chunkPolicy, 'M')
})

test('budget calibrates the real ceiling and sets chunkPolicy S when pressure >= 75%', () => {
  const now = Date.parse('2026-12-23T13:00:00Z')
  const b = evaluateHarnessBudget({
    harness: 'claude',
    now,
    samples: [{ ts: now - 30 * 60000, total: 8000 }],
    limits: [{ at: '2026-12-23T08:00:00Z', harness: 'claude', event: 'hit_limit', window5hTokens: 10000, window5hMessages: 20 }]
  })
  assert.equal(b.window5h.estimatedPct, 80)
  assert.equal(b.chunkPolicy, 'S')
  assert.ok(b.window5h.timeToOutageMin > 0)
})

test('chunker splits an L task when only S budget is available', () => {
  const splits = planAdaptiveChunks(
    [{ id: 'big-1', title: 'Big feature', status: 'pronta', kind: 'code', effort: 'L' }],
    { claude: { chunkPolicy: 'none' }, antigravity: { chunkPolicy: 'S' } }
  )
  assert.equal(splits.length, 1)
  assert.equal(splits[0].type, 'task_split')
  assert.equal(splits[0].chunks.length, 3)
  assert.equal(splits[0].chunks[0].effort, 'S')
  assert.deepEqual(splits[0].chunks[1].dependsOn, ['big-1--spec'])
})

test('skill-aware router prefers the harness with the higher empirical approval rate', () => {
  const budgets = {
    a: { available: true, chunkPolicy: 'L', window5h: { estimatedPct: 20 } },
    b: { available: true, chunkPolicy: 'L', window5h: { estimatedPct: 20 } }
  }
  const choice = selectHarness(
    { id: 'r1', kind: 'review', effort: 'S' },
    ['a', 'b'],
    {
      budgets,
      used: {},
      capacities: { a: 2, b: 2 },
      stats: {
        'a:review': { done: 1, failed: 5, totalLatencyMs: 60000 },
        'b:review': { done: 8, failed: 0, totalLatencyMs: 30000 }
      }
    }
  )
  assert.equal(choice.harness, 'b')
})

test('triage applies exponential backoff and reconciles completed transcripts', () => {
  assert.equal(backoffMs(1, 1000, 10000), 1000)
  assert.equal(backoffMs(3, 1000, 10000), 4000)
  const rec = classifyFailure(
    { id: 'x1', status: 'falhou', block: 'timeout' },
    { transcriptResult: { ok: true, text: 'done', steps: 7 } }
  )
  assert.equal(rec.category, 'reconciled_completed')
  assert.equal(rec.policy.toStatus, 'concluida')
})

test('planTick combines triage, adaptive chunking and dispatch, respecting failover', () => {
  const now = Date.parse('2026-12-23T13:30:00Z')
  const state = {
    tasks: [
      { id: 'big', title: 'Big', status: 'pronta', kind: 'code', effort: 'L', dependsOn: [] },
      { id: 'old', title: 'Old', status: 'falhou', harness: 'ag', runId: 'r1', block: 'sandbox' },
      // Portuguese on purpose: it matches input ("superseded").
      { id: 'dup', title: 'Dup', status: 'falhou', harness: 'ag', block: 'Substituída.' }
    ],
    stats: {}
  }
  const out = planTick(
    state,
    { wip: 3, harnesses: ['claude', 'ag'], capacity: { claude: 2, ag: 2 } },
    {
      now,
      budgets: {
        claude: { available: false, chunkPolicy: 'none' },
        ag: { available: true, chunkPolicy: 'S', window5h: { estimatedPct: 80 } }
      },
      readTranscript: (t) => (t.runId === 'r1' ? { ok: true, text: 'ok', steps: 5 } : null)
    }
  )
  assert.equal(out.triage.totalIssues, 2)
  assert.equal(out.splits, 1)
  assert.equal(out.launched, 1)
  const dispatched = out.emitted.find((e) => e.type === 'task_dispatched')
  assert.equal(dispatched.taskId, 'big--spec')
  assert.equal(dispatched.harness, 'ag')
})

test('enrichedEnv adds the binary directories to PATH', () => {
  const env = enrichedEnv(['/custom/node/bin/node', '/custom/claude/bin/claude'], { PATH: '/usr/bin:/bin' })
  assert.ok(env.PATH.startsWith('/custom/node/bin:/custom/claude/bin:'))
  assert.ok(env.PATH.endsWith('/usr/bin:/bin'))
})

test('worktree creates and removes an isolated branch safely', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-wt-'))
  const repo = join(dir, 'repo')
  const wtBase = join(dir, 'wts')
  try {
    spawnSync('git', ['init', '-b', 'main', repo], { encoding: 'utf8' })
    spawnSync('git', ['config', 'user.email', 'test@local'], { cwd: repo, encoding: 'utf8' })
    spawnSync('git', ['config', 'user.name', 'Test'], { cwd: repo, encoding: 'utf8' })
    writeFileSync(join(repo, 'a.txt'), 'hi\n', 'utf8')
    spawnSync('git', ['add', '.'], { cwd: repo, encoding: 'utf8' })
    spawnSync('git', ['commit', '-m', 'init'], { cwd: repo, encoding: 'utf8' })

    const created = createWorktree(repo, 'task/alpha', wtBase)
    assert.equal(created.ok, true)
    assert.ok(created.path.includes('task-alpha'))

    assert.equal(releaseWorktree(repo, created), null)
    assert.equal(existsSync(created.path), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('runLoop runs real tasks, recovers a failure via triage/failover and produces a scorecard', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-loop-'))
  const log = join(dir, 'events.jsonl')
  try {
    appendEvent(log, { type: 'task_added', task: { id: 'r1', title: 'R1', kind: 'review', effort: 'S' } })
    appendEvent(log, { type: 'task_added', task: { id: 'r2', title: 'R2', kind: 'review', effort: 'S' } })

    const out = await runLoop({
      logPath: log,
      maxTicks: 5,
      config: { wip: 2, harnesses: ['a', 'b'], capacity: { a: 1, b: 1 } },
      budgetsProvider: () => ({
        a: { available: true, chunkPolicy: 'L', window5h: { estimatedPct: 10 } },
        b: { available: true, chunkPolicy: 'L', window5h: { estimatedPct: 10 } }
      }),
      executeTask: async (task) => {
        if (task.id === 'r1' && task.attempts === 1) {
          return { ok: false, error: 'You hit your 5-hour limit' }
        }
        return { ok: true, tokens: 1200, stdout: 'approved' }
      }
    })

    const score = evaluateEvents(readEvents(log))
    assert.equal(score.tasksCompleted, 2)
    assert.equal(score.tasksFailedNow, 0)
    assert.ok(score.triageActions >= 1)
    assert.ok(out.totalDispatched >= 3)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('codex, disabled to conserve credits, never gets a dispatch', () => {
  const choice = selectHarness(
    { id: 'c1', kind: 'code', effort: 'S' },
    ['codex', 'antigravity'],
    {
      budgets: {
        codex: { available: false, chunkPolicy: 'none' },
        antigravity: { available: true, chunkPolicy: 'M', window5h: { estimatedPct: null } }
      },
      used: {},
      capacities: { codex: 1, antigravity: 3 },
      stats: {}
    }
  )
  assert.equal(choice.harness, 'antigravity')
})

test('coordinator_handoff transfers coordination via events.jsonl', () => {
  const state = projectState([
    { seq: 1, at: '2026-12-23T13:00:00Z', type: 'coordinator_handoff', from: 'grok', to: 'antigravity', reason: 'rate_limit' }
  ])
  assert.equal(state.coordinator.current, 'antigravity')
  assert.equal(state.coordinator.from, 'grok')
})

test('self-aware rca diagnoses from the KB, exposes the topology and lets the KB grow', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-rca-'))
  const kbPath = join(dir, 'kb.json')
  try {
    addFailureMode(kbPath, {
      id: 'FM-TEST-1',
      archetype: 'cli-adapter',
      pattern: 'custom boom',
      title: 'Custom boom',
      rootCause: 'test root cause',
      remediation: 'restart adapter'
    })
    const diag = diagnoseSymptom({ symptom: 'got custom boom on worker', kbPath })
    assert.equal(diag.method, 'kb_match')
    assert.equal(diag.matchedModes[0].id, 'FM-TEST-1')
    assert.ok(diag.affectedComponents.some((c) => c.name === 'adapters'))
    assert.ok(TOPOLOGY.scheduler.dependsOn.includes('triage'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
