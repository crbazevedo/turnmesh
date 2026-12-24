/**
 * Deterministic TurnMesh always-on loop policy.
 *
 * Eliminates ad-hoc reactions, stale active work, and silent idle loops by
 * evaluating live signals in a strict, total priority order.
 */
export function evaluateLoopPolicy(input = {}) {
  const rawNow = input.now
  const now = typeof rawNow === 'string'
    ? (Number.isFinite(Date.parse(rawNow)) ? Date.parse(rawNow) : Date.now())
    : (Number.isFinite(rawNow) ? rawNow : Date.now())
  const panelOk = input.panelOk !== false
  const triageIssues = Number(input.triageIssues ?? 0)
  const failedCi = Array.isArray(input.failedCi) ? input.failedCi : []
  const activeTasks = Array.isArray(input.activeTasks) ? input.activeTasks : []
  const readyTasks = Array.isArray(input.readyTasks) ? input.readyTasks : []
  const pendingGates = Number(input.pendingGates ?? 0)
  const lowWatermark = Number(input.lowWatermark ?? 0)
  const lowWatermarkRefill = lowWatermark > 0 && readyTasks.length < lowWatermark
  const staleTaskMs = input.staleTaskMs ?? 10 * 60 * 1000
  const retroIntervalMs = input.retroIntervalMs ?? 60 * 60 * 1000
  const parsedRetro = input.lastRetroAt ? Date.parse(input.lastRetroAt) : 0
  const lastRetroMs = Number.isFinite(parsedRetro) ? parsedRetro : 0

  if (!panelOk) {
    return { action: 'restart_panel', reason: 'panel_down', priority: 1 }
  }
  if (failedCi.length > 0) {
    return { action: 'fix_ci', reason: 'failed_ci', priority: 2, targets: failedCi }
  }
  if (triageIssues > 0) {
    return { action: 'run_triage', reason: 'triage_issues', priority: 3, count: triageIssues }
  }

  const stale = activeTasks.filter((t) => {
    const rawStarted = t.started_at ?? t.dispatchedAt ?? t.startedAt
    const started = typeof rawStarted === 'string' ? Date.parse(rawStarted) : rawStarted
    if (!Number.isFinite(started)) return true
    return (now - started) > staleTaskMs
  })
  if (stale.length > 0) {
    return { action: 'diagnose_stale', reason: 'stale_active_task', priority: 4, taskIds: stale.map((t) => t.id) }
  }
  if (activeTasks.length > 0) {
    return { action: 'monitor_active', reason: 'active_work', priority: 5, count: activeTasks.length, ...(lowWatermarkRefill ? { lowWatermarkRefill: true } : {}) }
  }
  if (readyTasks.length > 0) {
    return { action: 'dispatch_ready', reason: 'ready_tasks', priority: 6, taskId: readyTasks[0].id, ...(lowWatermarkRefill ? { lowWatermarkRefill: true } : {}) }
  }
  if (now - lastRetroMs >= retroIntervalMs) {
    return { action: 'run_retro', reason: 'retro_due', priority: 7 }
  }
  if (pendingGates > 0 && input.allowProactive === false) {
    return { action: 'await_gate', reason: 'pending_gates', priority: 8, count: pendingGates }
  }
  return pendingGates > 0
    ? { action: 'trigger_proactive', reason: 'idle_with_pending_gates', priority: 9, pendingGates, ...(lowWatermarkRefill ? { lowWatermarkRefill: true } : {}) }
    : { action: 'trigger_proactive', reason: 'idle_empty_backlog', priority: 9, ...(lowWatermarkRefill ? { lowWatermarkRefill: true } : {}) }
}
