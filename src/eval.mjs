import { projectState } from './events.mjs'

/**
 * Closed-loop evaluation metrics derived directly from append-only events.jsonl.
 * Tracks first-pass rate, rework rate, latency, and empirical harness/kind leaderboard.
 */
export function evaluateEvents(events) {
  const state = projectState(events)
  const activeTasks = state.tasks.filter((t) => t.status !== 'arquivada')
  const completed = state.tasks.filter((t) => t.status === 'concluida')
  const firstPass = completed.filter((t) => (t.attempts || 1) === 1).length
  const activeIds = new Set(activeTasks.map((t) => t.id))
  const failedEvents = events.filter((e) => e.type === 'task_failed' && activeIds.has(e.taskId)).length
  const triagedEvents = events.filter((e) => e.type === 'task_triaged').length
  const splitEvents = events.filter((e) => e.type === 'task_split').length
  const limitEvents = events.filter((e) => e.type === 'harness_unavailable' && e.reason === 'rate_limit').length

  const leaderboard = Object.values(state.stats).map((s) => {
    const total = s.done + s.failed
    return {
      harness: s.harness,
      kind: s.kind,
      done: s.done,
      failed: s.failed,
      successRate: total > 0 ? Number((s.done / total).toFixed(3)) : null,
      avgLatencyMs: s.done > 0 ? Math.round(s.totalLatencyMs / s.done) : null,
      avgTokens: s.tokensMeasured > 0 ? Math.round(s.totalTokens / s.tokensMeasured) : null,
      tokensMeasured: s.tokensMeasured
    }
  }).sort((a, b) => (b.successRate ?? 0) - (a.successRate ?? 0))

  return {
    lastSeq: state.lastSeq,
    tasksTotal: activeTasks.length,
    tasksCompleted: completed.length,
    tasksFailedNow: state.tasks.filter((t) => t.status === 'falhou').length,
    firstPassRate: completed.length > 0 ? Number((firstPass / completed.length).toFixed(3)) : null,
    reworkRate: activeTasks.length > 0 ? Number((failedEvents / activeTasks.length).toFixed(3)) : 0,
    triageActions: triagedEvents,
    adaptiveSplits: splitEvents,
    rateLimitHits: limitEvents,
    leaderboard
  }
}
