import { existsSync, readFileSync } from 'node:fs'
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
 */
export function loadDriverState(statePath) {
  if (!statePath || !existsSync(statePath)) {
    return { mode: 'balanced', lastRunAt: {}, candidateMode: null, candidateStreak: 0 }
  }
  try {
    const raw = JSON.parse(readFileSync(statePath, 'utf8'))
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
  } catch {
    return { mode: 'balanced', lastRunAt: {}, candidateMode: null, candidateStreak: 0 }
  }
}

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
        if (res && typeof res.then === 'function') res.catch(() => {})
      } catch (err) {
        ok = false
        errors.push({ loop: loop.id, error: String(err?.message || err) })
        if (logPath) {
          appendEvent(logPath, { type: 'outer_loop.error', loop: loop.id, mode: nextMode, error: String(err?.message || err), at: nowIso })
        }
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

  return {
    mode: nextMode,
    switched,
    recommended: advice.preset,
    fired,
    errors,
    nextDelayMs: postEval.nextDelayMs,
    watchdog,
    state: finalState
  }
}
