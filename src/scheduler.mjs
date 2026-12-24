import { matchTaskToAgents } from './archetypes.mjs'
import { planAdaptiveChunks } from './chunker.mjs'
import { selectHarness } from './router.mjs'
import { triageTasks } from './triage.mjs'

const ACTIVE = new Set(['despachada', 'em_curso', 'revisao', 'integracao'])

export const SCHEDULER_MODES = Object.freeze(['continuous_work_stealing', 'batch_turn'])
export const DEFAULT_SCHEDULER_MODE = 'continuous_work_stealing'

export function depsDone(task, taskMap) {
  return (task.dependsOn || []).every((id) => {
    const dep = taskMap.get(id)
    return dep && (dep.status === 'concluida' || dep.status === 'arquivada')
  })
}

/**
 * Pure, deterministic, zero-I/O control-plane tick.
 * Consumes projected state + budgets and emits domain events to append.
 */
export function planTick(state, config = {}, env = {}) {
  const now = env.now ?? Date.now()
  const wip = config.wip ?? 6
  const harnesses = config.harnesses || Object.keys(config.capacity || {})
  const capacities = config.capacity || {}
  const budgets = env.budgets || {}
  const allowSplit = config.adaptiveChunking !== false

  const emitted = []
  const taskMap = new Map(state.tasks.map((t) => [t.id, { ...t }]))

  // 1. Triage failures and stale active tasks first
  const triage = triageTasks([...taskMap.values()], {
    now,
    staleSec: config.staleActiveSec ?? 600,
    readTranscript: env.readTranscript
  })
  for (const f of triage.findings) {
    emitted.push({
      type: 'task_triaged',
      taskId: f.id,
      category: f.category,
      action: f.policy.action,
      toStatus: f.policy.toStatus,
      nextRetryAt: f.nextRetryAt || null
    })
    const local = taskMap.get(f.id)
    if (local) {
      local.status = f.policy.toStatus
      if (f.nextRetryAt) local.nextRetryAt = f.nextRetryAt
    }
    if (f.category === 'rate_limit' && f.harness) {
      emitted.push({
        type: 'harness_unavailable',
        measured: false, // seen in an error message, which carries no usage numbers
        harness: f.harness,
        reason: 'rate_limit',
        until: new Date(now + (config.defaultCooldownMs ?? 15 * 60000)).toISOString()
      })
    }
  }

  // 2. Adaptive effort-aware chunking if oversized tasks cannot fit any open harness
  const splits = planAdaptiveChunks([...taskMap.values()], budgets, { allowSplit })
  for (const s of splits) {
    emitted.push(s)
    const parent = taskMap.get(s.parentId)
    if (parent) parent.status = 'arquivada'
    for (const c of s.chunks) taskMap.set(c.id, { ...c, status: 'pronta' })
  }

  // 3. Skill-aware dispatch respecting WIP, capacity, DAG deps, and retry backoff
  const used = {}
  let running = 0
  for (const t of taskMap.values()) {
    if (ACTIVE.has(t.status)) {
      running += 1
      if (t.harness) used[t.harness] = (used[t.harness] || 0) + 1
    }
  }

  const slots = Math.max(0, wip - running)
  let launched = 0
  for (const t of taskMap.values()) {
    if (launched >= slots) break
    if (t.status !== 'pronta') continue
    if (!depsDone(t, taskMap)) continue
    if (t.nextRetryAt && Date.parse(t.nextRetryAt) > now) continue

    const choice = selectHarness(t, harnesses, { budgets, stats: state.stats || {}, used, capacities, capabilities: config.capabilities })
    if (!choice) continue

    const rawMatch = t.archetypeMatch || matchTaskToAgents(t)
    const archetypeMatch = t.archetypeMatch || {
      archetypeId: rawMatch.archetype.id,
      expertIds: rawMatch.experts.map((e) => e.id),
      skills: rawMatch.skills,
      tools: rawMatch.tools,
      score: rawMatch.score,
      catalogVersion: rawMatch.catalogVersion
    }

    emitted.push({
      type: 'task_dispatched',
      taskId: t.id,
      harness: choice.harness,
      score: choice.score,
      archetypeMatch,
      ...(choice.modelPolicy ? { modelPolicy: choice.modelPolicy } : {})
    })
    used[choice.harness] = (used[choice.harness] || 0) + 1
    launched += 1
  }

  return { emitted, triage, launched, splits: splits.length, mode: config.schedulerMode || DEFAULT_SCHEDULER_MODE }
}

/**
 * Event-driven continuous work-stealing replan (DEFAULT mode).
 *
 * Unlike a batch turn barrier that waits for the slowest worst-case harness,
 * whenever ANY task finishes/fails or capacity opens, stepOnEvent() immediately
 * updates that task and dispatches new ready work onto freed harnesses while
 * slower tasks continue running uninterrupted.
 */
export function stepOnEvent(state, event = {}, config = {}, env = {}) {
  const mode = config.schedulerMode || DEFAULT_SCHEDULER_MODE
  const nextTasks = (state.tasks || []).map((t) => ({ ...t }))
  const idx = event.taskId ? nextTasks.findIndex((t) => t.id === event.taskId) : -1

  if (idx !== -1 && (event.type === 'task_completed' || event.type === 'task_failed' || event.type === 'task_cancelled')) {
    nextTasks[idx].status = event.type === 'task_completed' ? 'concluida' : event.type === 'task_failed' ? 'falhou' : 'arquivada'
    if (event.error) nextTasks[idx].lastError = event.error
    if (event.reason) nextTasks[idx].failureReason = event.reason
  }

  const stillRunning = nextTasks.filter((t) => ACTIVE.has(t.status)).map((t) => t.id)
  if (mode === 'batch_turn' && stillRunning.length > 0) {
    return {
      mode,
      replanned: false,
      replanReason: 'batch_barrier_waiting',
      stillRunning,
      emitted: [],
      launched: 0,
      splits: 0
    }
  }

  const tick = planTick({ ...state, tasks: nextTasks }, { ...config, schedulerMode: mode }, env)
  return {
    mode,
    replanned: true,
    replanReason: event.type || 'slot_freed',
    stillRunning,
    ...tick
  }
}

/**
 * Computes the next optimal wakeup time for an event-driven loop.
 * Prefers immediate wakeup (delayMs: 0) when work is ready now, exact timer
 * alignment to the earliest retry backoff or harness cooldown, and falls back
 * to a safety watchdog ceiling when idle.
 */
export function nextWakeup(state, config = {}, env = {}) {
  const now = env.now ?? Date.now()
  const watchdogMs = config.watchdogMs ?? 60000
  const budgets = env.budgets || {}
  const taskMap = new Map((state.tasks || []).map((t) => [t.id, t]))

  let earliestAt = null
  let earliestReason = null

  const consider = (ts, reason) => {
    if (!Number.isFinite(ts)) return
    if (ts <= now) {
      earliestAt = now
      earliestReason = reason
      return
    }
    if (earliestAt === null || ts < earliestAt) {
      earliestAt = ts
      earliestReason = reason
    }
  }

  for (const t of taskMap.values()) {
    if (t.status === 'pronta' && depsDone(t, taskMap)) {
      if (!t.nextRetryAt) {
        return { reason: 'ready_task', at: now, delayMs: 0, taskId: t.id }
      }
      consider(Date.parse(t.nextRetryAt), 'retry_backoff')
    }
  }

  for (const [harness, b] of Object.entries(budgets)) {
    if (b?.cooldownUntil) consider(Date.parse(b.cooldownUntil), `cooldown:${harness}`)
    if (b?.resetAt && b?.available === false) consider(Date.parse(b.resetAt), `quota_reset:${harness}`)
  }

  if (earliestAt !== null) {
    const rawDelay = Math.max(0, earliestAt - now)
    const delayMs = Math.min(rawDelay, watchdogMs)
    return { reason: rawDelay <= watchdogMs ? earliestReason : 'watchdog', at: now + delayMs, delayMs }
  }

  return { reason: 'watchdog', at: now + watchdogMs, delayMs: watchdogMs }
}
