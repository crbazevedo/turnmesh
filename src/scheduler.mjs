import { matchTaskToAgents } from './archetypes.mjs'
import { readResetTime } from './budget.mjs'
import { planAdaptiveChunks } from './chunker.mjs'
import { selectHarness } from './router.mjs'
import { triageTasks } from './triage.mjs'

const ACTIVE = new Set(['despachada', 'em_curso', 'revisao', 'integracao'])

export const SCHEDULER_MODES = Object.freeze(['continuous_work_stealing', 'batch_turn'])
export const DEFAULT_SCHEDULER_MODE = 'continuous_work_stealing'

/**
 * Whether every dependency finished. A split task is finished when all its parts are.
 * Any other archived task (cancelled or superseded) never delivered, so it does not count.
 */
export function depsDone(task, taskMap) {
  const done = (id, seen) => {
    const dep = taskMap.get(id)
    if (dep?.status !== 'arquivada') return dep?.status === 'concluida'
    return !seen.includes(id) && dep.chunks?.length > 0 && dep.chunks.every((c) => done(c, [...seen, id]))
  }
  return (task.dependsOn || []).every((id) => done(id, []))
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
  const budgets = { ...env.budgets }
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
      // The budgets were read before this outage was known.
      const known = env.budgets?.[f.harness]
      const reset = known?.available === false ? readResetTime(known.resetAt) : now
      budgets[f.harness] = { ...budgets[f.harness], available: false, chunkPolicy: 'none' }
      emitted.push({
        type: 'harness_unavailable',
        measured: false, // seen in an error message, which carries no usage numbers
        harness: f.harness,
        reason: 'rate_limit',
        // An outage already known without a reset time stays that way. A new one gets a cooldown.
        until: reset === null ? null : new Date(reset > now ? reset : now + (config.defaultCooldownMs ?? 15 * 60000)).toISOString()
      })
    }
  }

  // 2. Adaptive effort-aware chunking if oversized tasks cannot fit any open harness
  const startable = (t) => t.status === 'pronta' && depsDone(t, taskMap) && !(Date.parse(t.nextRetryAt) > now)
  const splits = planAdaptiveChunks([...taskMap.values()].filter(startable), budgets, { allowSplit })
  for (const s of splits) {
    emitted.push(s)
    const parent = taskMap.get(s.parentId)
    if (parent) Object.assign(parent, { status: 'arquivada', chunks: s.chunks.map((c) => c.id) })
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
    if (!startable(t)) continue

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
    // Triage reads `block`, as projectState stores it, so an outage here is recognised too.
    if (event.type === 'task_failed') {
      nextTasks[idx].block = [event.reason, event.error].filter(Boolean).join(': ') || 'unknown'
      nextTasks[idx].failureKind = event.failureKind || null
    }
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
 * Prefers immediate wakeup (delayMs: 0) when a tick would start work now, exact
 * timer alignment to the earliest retry backoff or harness cooldown, and falls
 * back to a safety watchdog ceiling when idle or when no harness can take the
 * work. Without budgets in `env`, any ready task counts as startable.
 */
export function nextWakeup(state, config = {}, env = {}) {
  const now = env.now ?? Date.now()
  const watchdogMs = config.watchdogMs ?? 60000
  const budgets = env.budgets || {}
  const taskMap = new Map((state.tasks || []).map((t) => [t.id, t]))

  let earliestAt = null
  let earliestReason = null

  const consider = (ts, reason) => {
    // A time already past changes nothing by itself; waking for it again would spin.
    if (!Number.isFinite(ts) || ts <= now) return
    if (earliestAt === null || ts < earliestAt) {
      earliestAt = ts
      earliestReason = reason
    }
  }

  const known = Object.keys(budgets)
  // In batch mode nothing starts until the running tasks end, and their end is an event of its own.
  const barrier = config.schedulerMode === 'batch_turn' && [...taskMap.values()].some((t) => ACTIVE.has(t.status))
  if (known.length && !barrier) {
    const next = planTick({ ...state, tasks: [...taskMap.values()] }, config, { ...env, now })
      .emitted.find((e) => e.type === 'task_dispatched' || e.type === 'task_split')
    if (next) return { reason: 'ready_task', at: now, delayMs: 0, taskId: next.taskId ?? next.parentId }
  }
  for (const t of taskMap.values()) {
    if (t.status !== 'pronta' || !depsDone(t, taskMap)) continue
    const retryAt = Date.parse(t.nextRetryAt)
    if (retryAt > now) consider(retryAt, 'retry_backoff')
    else if (!known.length && !barrier) return { reason: 'ready_task', at: now, delayMs: 0, taskId: t.id }
  }

  for (const [harness, b] of Object.entries(budgets)) {
    if (b?.cooldownUntil) consider(Date.parse(b.cooldownUntil), `cooldown:${harness}`)
    if (b?.resetAt && b?.available === false) consider(readResetTime(b.resetAt), `quota_reset:${harness}`)
  }

  if (earliestAt !== null) {
    const rawDelay = Math.max(0, earliestAt - now)
    const delayMs = Math.min(rawDelay, watchdogMs)
    return { reason: rawDelay <= watchdogMs ? earliestReason : 'watchdog', at: now + delayMs, delayMs }
  }

  return { reason: 'watchdog', at: now + watchdogMs, delayMs: watchdogMs }
}
