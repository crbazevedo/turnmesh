#!/usr/bin/env node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { evaluateHarnessBudget } from './budget.mjs'
import { appendEvent, projectState, readEvents } from './events.mjs'
import { planTick } from './scheduler.mjs'

function runDemo() {
  const dir = mkdtempSync(join(tmpdir(), 'turnmesh-demo-'))
  const log = join(dir, 'events.jsonl')
  const now = Date.parse('2026-12-23T13:30:00Z')
  const iso = (offsetMin) => new Date(now + offsetMin * 60000).toISOString()

  try {
    // Seed history so skill-aware router sees empirical performance
    appendEvent(log, { type: 'task_added', at: iso(-90), task: { id: 'hist-r1', title: 'Past review', kind: 'review', harness: 'claude', effort: 'S' } })
    appendEvent(log, { type: 'task_dispatched', at: iso(-89), taskId: 'hist-r1', harness: 'claude' })
    appendEvent(log, { type: 'task_completed', at: iso(-87), taskId: 'hist-r1', latencyMs: 120000, tokens: 45000 })

    // Live tasks: one oversized L task, one failed task that actually finished, one superseded task
    appendEvent(log, { type: 'task_added', at: iso(-20), task: { id: 'feat-auth', title: 'Auth refactor', kind: 'code', harness: 'claude', effort: 'L' } })
    appendEvent(log, { type: 'task_added', at: iso(-15), task: { id: 'rev-old', title: 'Review with stale failure', kind: 'review', harness: 'antigravity', effort: 'S', runId: 'run-42' } })
    appendEvent(log, { type: 'task_failed', at: iso(-10), taskId: 'rev-old', reason: 'Parada pedindo BypassSandbox' })
    appendEvent(log, { type: 'task_added', at: iso(-12), task: { id: 'rev-dup', title: 'Superseded retry', kind: 'review', harness: 'antigravity', effort: 'S' } })
    appendEvent(log, { type: 'task_failed', at: iso(-9), taskId: 'rev-dup', reason: 'Substituída por outra tentativa.' })

    // Simulate Claude hitting its 5h window limit (so chunkPolicy = none; Antigravity is at 80% -> chunkPolicy = S)
    appendEvent(log, { type: 'harness_unavailable', at: iso(-5), harness: 'claude', reason: 'rate_limit', until: iso(15), window5hTokens: 18000000, window5hMessages: 320 })

    const state = projectState(readEvents(log))
    const budgets = {
      claude: evaluateHarnessBudget({ harness: 'claude', samples: [], limits: state.limits, availability: state.availability.claude, now }),
      antigravity: evaluateHarnessBudget({
        harness: 'antigravity',
        samples: [{ ts: now - 30 * 60000, total: 80000 }],
        limits: [{ at: iso(-200), harness: 'antigravity', event: 'hit_limit', window5hTokens: 100000, window5hMessages: 50 }],
        availability: { available: true },
        now
      })
    }

    const tick = planTick(
      state,
      { wip: 4, harnesses: ['claude', 'antigravity'], capacity: { claude: 2, antigravity: 3 } },
      { now, budgets, readTranscript: (t) => (t.runId === 'run-42' ? { ok: true, text: 'approved', steps: 12 } : null) }
    )
    for (const e of tick.emitted) appendEvent(log, { ...e, at: iso(0) })

    const finalEvents = readEvents(log)
    const finalState = projectState(finalEvents)
    const midState = projectState(readEvents(log, { upToSeq: 5 }))

    console.log(JSON.stringify({
      demo: 'turnmesh',
      replayAtSeq5Tasks: midState.tasks.length,
      finalEvents: finalEvents.length,
      triageSummary: {
        totalIssues: tick.triage.totalIssues,
        byCategory: tick.triage.byCategory,
        autoRecoverable: tick.triage.autoRecoverable
      },
      adaptiveSplits: tick.splits,
      dispatchedCount: tick.launched,
      budgets: {
        claude: { available: budgets.claude.available, etaMin: budgets.claude.etaToAvailableMin, chunkPolicy: budgets.claude.chunkPolicy },
        antigravity: { available: budgets.antigravity.available, estimatedPct: budgets.antigravity.window5h.estimatedPct, chunkPolicy: budgets.antigravity.chunkPolicy }
      },
      tasksFinal: finalState.tasks.map((t) => ({ id: t.id, status: t.status, harness: t.harness, effort: t.effort, parentId: t.parentId || null }))
    }, null, 2))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const cmd = process.argv[2] || 'help'
if (cmd === 'demo') {
  runDemo()
} else if (cmd === 'replay') {
  const log = process.argv[3]
  const atIdx = process.argv.indexOf('--at')
  const upToSeq = atIdx !== -1 ? Number(process.argv[atIdx + 1]) : null
  console.log(JSON.stringify(projectState(readEvents(log, { upToSeq })), null, 2))
} else if (cmd === 'events') {
  const log = process.argv[3]
  console.log(JSON.stringify(readEvents(log), null, 2))
} else {
  console.log('Usage: turnmesh <demo | replay <events.jsonl> [--at <seq>] | events <events.jsonl>>')
}
