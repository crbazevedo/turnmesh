import { readFileSync } from 'node:fs'
import { writeJsonAtomic } from './atomic.mjs'
import { appendEvent } from './events.mjs'
import { evaluateOuterLoops, PRESET_MODES, recommendPreset } from './outer-loops.mjs'
import { OUTER_LOOP_FSMS, resolveNodeDispatchEnvelope } from './loop-fsm.mjs'

function normalizeNow(rawNow) {
  if (typeof rawNow === 'number' && Number.isFinite(rawNow)) return rawNow
  if (typeof rawNow === 'string') {
    const parsed = Date.parse(rawNow)
    if (Number.isFinite(parsed)) return parsed
  }
  return Date.now()
}

/**
 * Persistent outer-loop driver for TurnMesh v0.5.0 (TM-041 / TM-043).
 *
 * Reads/writes durable loop state atomically (`lastRunAt`, validated active
 * preset, and hysteresis counter), isolates callback errors, enters
 * `release_freeze` immediately, recomputes `nextDelayMs` after firing, and
 * logs structured events to `events.jsonl`.
 *
 * A damaged state file stops the step and is left as it is: starting over could
 * silently end a release freeze and forget when each loop last ran.
 */
function readState(statePath) {
  let text
  try { text = readFileSync(statePath, 'utf8') } catch (err) { if (err.code === 'ENOENT') return {}; throw err }
  let raw = null
  try { raw = JSON.parse(text) } catch { /* reported below */ }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`loop state is damaged and was left as it is: repair or remove ${statePath}`)
  return raw
}

export function loadDriverState(statePath) {
  const raw = statePath ? readState(statePath) : {}
  const validMode = typeof raw.mode === 'string' && Object.hasOwn(PRESET_MODES, raw.mode)
    ? raw.mode
    : 'balanced'
  return {
    mode: validMode,
    lastRunAt: raw.lastRunAt && typeof raw.lastRunAt === 'object' ? raw.lastRunAt : {},
    candidateMode: typeof raw.candidateMode === 'string' && Object.hasOwn(PRESET_MODES, raw.candidateMode)
      ? raw.candidateMode
      : null,
    candidateStreak: Number.isFinite(raw.candidateStreak) ? raw.candidateStreak : 0
  }
}

// Runs whose promise rejected, each with the run before it, so that a later
// failure never goes back to a run that failed too.
const failedRuns = new Map()

/**
 * Fires the loops that are due. `onLoopDue` may return a promise. The step does
 * not wait for it: the loop counts as fired, and if the promise rejects, the
 * failure is logged and the loop becomes due again. `settled` then resolves,
 * once every such promise has ended, with the failures. It never rejects.
 * `nextDelayMs` cannot know of them, so step again soon if there are any.
 */
export function stepOuterLoopDriver({
  statePath,
  logPath = null,
  budgets = {},
  backlog = {},
  overrides = {},
  tasks = [],
  pendingGates = [],
  env = {},
  requiredEnv = [],
  hysteresis = 2,
  now: rawNow = Date.now(),
  onLoopDue = null
} = {}) {
  const now = normalizeNow(rawNow)
  const nowIso = new Date(now).toISOString()
  const state = loadDriverState(statePath)
  const advice = recommendPreset({ budgets, backlog })

  // Non-blocking per-task gates + em_curso continuity: gated taskIds never stall other ready work
  const gatedIds = new Set()
  for (const g of Array.isArray(pendingGates) ? pendingGates : []) {
    for (const id of Array.isArray(g?.taskIds) ? g.taskIds : []) gatedIds.add(id)
  }
  const safeTasks = Array.isArray(tasks) ? tasks : []
  const continuing = safeTasks.filter((t) => t?.status === 'em_curso').map((t) => t.id)
  const gated = safeTasks.filter((t) => gatedIds.has(t?.id) && t?.status !== 'em_curso').map((t) => t.id)
  const ready = safeTasks
    .filter((t) => t?.status === 'pronta' && !gatedIds.has(t?.id))
    .map((t) => t.id)
  const missingEnv = (Array.isArray(requiredEnv) ? requiredEnv : [])
    .filter((name) => !env || !env[name])
  const envStatus = { ok: missingEnv.length === 0, missing: missingEnv }

  // Enter release_freeze immediately (safety first); apply hysteresis otherwise
  let nextMode = state.mode
  let candidateMode = state.candidateMode
  let candidateStreak = state.candidateStreak
  let switched = false

  if (advice.preset === state.mode) {
    candidateMode = null
    candidateStreak = 0
  } else if (advice.preset === 'release_freeze') {
    nextMode = 'release_freeze'
    candidateMode = null
    candidateStreak = 0
    switched = true
  } else if (candidateMode === advice.preset) {
    candidateStreak += 1
  } else {
    candidateMode = advice.preset
    candidateStreak = 1
  }

  if (!switched && candidateMode && candidateStreak >= Math.max(1, hysteresis)) {
    nextMode = candidateMode
    candidateMode = null
    candidateStreak = 0
    switched = true
  }

  const evalRes = evaluateOuterLoops({
    mode: nextMode,
    overrides,
    lastRunAt: state.lastRunAt,
    now
  })

  const nextLastRunAt = { ...state.lastRunAt }
  const fired = []
  const errors = []
  const running = []

  const logError = (loop, err, at) => {
    const error = String(err?.message || err)
    if (logPath) appendEvent(logPath, { type: 'outer_loop.error', loop, mode: nextMode, error, at })
    return { loop, error }
  }
  const runKey = (loop, at) => JSON.stringify([statePath, loop, at])
  // Undoes this step's run time only. A later step may have run the loop again since.
  const undo = (saved, loop) => {
    if (saved.lastRunAt?.[loop] !== nowIso) return false
    let last = state.lastRunAt[loop]
    while (failedRuns.has(runKey(loop, last))) last = failedRuns.get(runKey(loop, last))
    if (last === undefined) delete saved.lastRunAt[loop]
    else saved.lastRunAt[loop] = last
    if (saved.watchdog?.at === nowIso) {
      saved.watchdog.fired = saved.watchdog.fired.filter((id) => id !== loop)
      saved.watchdog.errors.push(loop)
    }
    return true
  }
  const failLater = (loop, err) => {
    if (state.lastRunAt[loop] !== nowIso) failedRuns.set(runKey(loop, nowIso), state.lastRunAt[loop])
    undo(finalState, loop)
    const failure = { loop, error: String(err?.message || err) }
    // Nobody may be listening, so a problem here is returned and never thrown.
    try {
      logError(loop, err, new Date().toISOString())
      if (statePath) {
        const saved = readState(statePath)
        if (undo(saved, loop)) writeJsonAtomic(statePath, saved)
      }
    } catch (problem) { failure.notSaved = String(problem?.message || problem) }
    return failure
  }

  const persist = () => {
    const snapshot = {
      mode: nextMode,
      lastRunAt: nextLastRunAt,
      candidateMode,
      candidateStreak,
      updatedAt: nowIso
    }
    if (statePath) writeJsonAtomic(statePath, snapshot)
    return snapshot
  }

  for (const loop of evalRes.due) {
    let ok = true
    const fsm = OUTER_LOOP_FSMS[loop.id] || null
    const envelopes = fsm
      ? fsm.nodes.filter((n) => n.kind === 'agentic').map((n) => {
          try { return resolveNodeDispatchEnvelope(n) } catch { return null }
        }).filter(Boolean)
      : []
    if (typeof onLoopDue === 'function') {
      try {
        const res = onLoopDue(loop, { ready, continuing, gated, envelopes })
        if (res && typeof res.then === 'function') running.push([loop.id, res])
      } catch (err) {
        ok = false
        errors.push(logError(loop.id, err, nowIso))
      }
    }
    if (ok) {
      nextLastRunAt[loop.id] = nowIso
      fired.push(loop.id)
      if (logPath) {
        appendEvent(logPath, { type: 'outer_loop.fired', loop: loop.id, mode: nextMode, at: nowIso })
      }
    }
    persist()
  }

  if (switched && logPath) {
    appendEvent(logPath, {
      type: 'outer_loop.preset_switched',
      from: state.mode,
      to: nextMode,
      reasons: advice.reasons,
      at: nowIso
    })
  }

  const nextState = persist()
  // Recompute nextDelayMs AFTER updating nextLastRunAt so callers don't spin at 0ms
  const postEval = evaluateOuterLoops({
    mode: nextMode,
    overrides,
    lastRunAt: nextLastRunAt,
    now
  })

  const watchdog = {
    at: nowIso,
    mode: nextMode,
    fired: [...fired],
    errors: errors.map((e) => e.loop),
    nextDelayMs: postEval.nextDelayMs,
    ready,
    continuing,
    gated,
    env: envStatus
  }
  const finalState = { ...nextState, watchdog }
  if (statePath) writeJsonAtomic(statePath, finalState)
  const settled = Promise.all(running.map(([loop, res]) => Promise.resolve(res).then(() => null, (err) => failLater(loop, err))))
    .then((all) => all.filter(Boolean))

  return {
    mode: nextMode,
    switched,
    recommended: advice.preset,
    fired,
    errors,
    nextDelayMs: postEval.nextDelayMs,
    watchdog,
    state: finalState,
    ...(running.length && { settled })
  }
}
