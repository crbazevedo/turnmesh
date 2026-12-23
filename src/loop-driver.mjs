import { existsSync, readFileSync } from 'node:fs'
import { writeJsonAtomic } from './atomic.mjs'
import { appendEvent } from './events.mjs'
import { evaluateOuterLoops, recommendPreset } from './outer-loops.mjs'

/**
 * Persistent outer-loop driver for TurnMesh v0.5.0 (TM-041).
 *
 * Reads/writes durable loop state atomically (`lastRunAt`, active preset, and
 * hysteresis counter), evaluates due clocks, logs decisions to `events.jsonl`,
 * and avoids thrashing preset switches on single-tick blips.
 */
export function loadDriverState(statePath) {
  if (!statePath || !existsSync(statePath)) {
    return { mode: 'balanced', lastRunAt: {}, candidateMode: null, candidateStreak: 0 }
  }
  try {
    const raw = JSON.parse(readFileSync(statePath, 'utf8'))
    return {
      mode: typeof raw.mode === 'string' ? raw.mode : 'balanced',
      lastRunAt: raw.lastRunAt && typeof raw.lastRunAt === 'object' ? raw.lastRunAt : {},
      candidateMode: typeof raw.candidateMode === 'string' ? raw.candidateMode : null,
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
  now = Date.now(),
  onLoopDue = null
} = {}) {
  const state = loadDriverState(statePath)
  const advice = recommendPreset({ budgets, backlog })

  // Apply hysteresis so presets don't flap on transient single-tick spikes
  let nextMode = state.mode
  let candidateMode = state.candidateMode
  let candidateStreak = state.candidateStreak
  let switched = false

  if (advice.preset === state.mode) {
    candidateMode = null
    candidateStreak = 0
  } else if (candidateMode === advice.preset) {
    candidateStreak += 1
  } else {
    candidateMode = advice.preset
    candidateStreak = 1
  }

  if (candidateMode && candidateStreak >= Math.max(1, hysteresis)) {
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
  for (const loop of evalRes.due) {
    if (typeof onLoopDue === 'function') onLoopDue(loop)
    nextLastRunAt[loop.id] = new Date(now).toISOString()
    fired.push(loop.id)
    if (logPath) {
      appendEvent(logPath, { type: 'outer_loop.fired', loop: loop.id, mode: nextMode, at: new Date(now).toISOString() })
    }
  }

  if (switched && logPath) {
    appendEvent(logPath, {
      type: 'outer_loop.preset_switched',
      from: state.mode,
      to: nextMode,
      reasons: advice.reasons,
      at: new Date(now).toISOString()
    })
  }

  const nextState = {
    mode: nextMode,
    lastRunAt: nextLastRunAt,
    candidateMode,
    candidateStreak,
    updatedAt: new Date(now).toISOString()
  }
  if (statePath) writeJsonAtomic(statePath, nextState)

  return {
    mode: nextMode,
    switched,
    recommended: advice.preset,
    fired,
    nextDelayMs: evalRes.nextDelayMs,
    state: nextState
  }
}
