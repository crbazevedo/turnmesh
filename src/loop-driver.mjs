import { existsSync, readFileSync } from 'node:fs'
import { writeJsonAtomic } from './atomic.mjs'
import { appendEvent } from './events.mjs'
import { evaluateOuterLoops, PRESET_MODES, recommendPreset } from './outer-loops.mjs'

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
  hysteresis = 2,
  now: rawNow = Date.now(),
  onLoopDue = null
} = {}) {
  const now = normalizeNow(rawNow)
  const nowIso = new Date(now).toISOString()
  const state = loadDriverState(statePath)
  const advice = recommendPreset({ budgets, backlog })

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
    if (typeof onLoopDue === 'function') {
      try {
        const res = onLoopDue(loop)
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

  return {
    mode: nextMode,
    switched,
    recommended: advice.preset,
    fired,
    errors,
    nextDelayMs: postEval.nextDelayMs,
    state: nextState
  }
}
