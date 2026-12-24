/**
 * Continuous discovery (TM-173): an empty queue is a fault, not a rest state.
 *
 * The loop is always told which discovery loop to run next and for which
 * project. A run counts only once it is recorded, with the work it filed or the
 * reason it found none.
 */
import { admitTask } from './contract.mjs'
import { currentLease, LeaseError, recordEvents, statePaths, withStateLock } from './coordinator.mjs'
import { readEvents } from './events.mjs'
import { assertLease } from './handoff.mjs'
import { resolveOuterLoops } from './outer-loops.mjs'
import { loadRoutines, nextRoutine } from './routines.mjs'

export const DISCOVERY_LOOPS = Object.freeze(['bug_hunt', 'proactive_horizon', 'self_improve'])
export const DISCOVERY_DEFAULTS = Object.freeze({ lowWatermark: 2, idleBreachMs: 20 * 60000, widenAfter: 3 })
export const OUTER_SHARE = Object.freeze({ max_throughput: 0.3, balanced: 0.2, lean_conserve: 0.1, research_only: 1, release_freeze: 0.1 })

const ms = (v) => { const t = new Date(v ?? NaN).getTime(); return Number.isFinite(t) ? t : -Infinity }
const isText = (v) => typeof v === 'string' && v.trim() !== ''

/**
 * What to look into next, or null when nothing is due or the mode allows none.
 * `runs` are `discovery_run` events. A low queue ignores the intervals.
 * `widen` means the last runs found nothing, so looking in the same places again
 * is not enough. `idleMinutes` is only given while nothing is ready or running.
 */
export function nextDiscovery({ mode, overrides, runs = [], projects, ready = 0, active = 0, lastActivityAt = null, routines, outerShare = null, priorityReady = false, now, ...opts }) {
  const o = { ...DISCOVERY_DEFAULTS, ...opts }
  if (!Array.isArray(projects) || !projects.length) throw new Error('nextDiscovery needs at least one project')
  const { mode: resolvedMode, loops } = resolveOuterLoops(mode, overrides)
  if (priorityReady === true && typeof outerShare === 'number' && Number.isFinite(outerShare) && outerShare >= OUTER_SHARE[resolvedMode]) return null
  const lastRun = (loop, project = null) => Math.max(-Infinity, ...runs.filter((r) => r.loop === loop && (project === null || r.project === project)).map((r) => ms(r.at)))
  const oldest = (list, at) => list.reduce((best, x) => (at(x) < at(best) ? x : best))
  const enabled = DISCOVERY_LOOPS.filter((id) => loops[id].enabled)
  const starved = ready < o.lowWatermark
  // New ambitions wait while there is enough to do; bugs and our own flaws do not.
  const due = enabled.filter((id) => now - lastRun(id) >= loops[id].intervalSec * 1000 && (starved || id !== 'proactive_horizon'))
  const pick = due.length ? due : starved ? enabled : []
  if (!pick.length) return null
  const loop = oldest(pick, (id) => lastRun(id))
  const project = oldest(projects, (p) => lastRun(loop, p))
  const recent = [...runs].sort((a, b) => ms(a.at) - ms(b.at)).slice(-o.widenAfter)
  const lastSign = Math.max(ms(lastActivityAt), ...runs.map((r) => ms(r.at)))
  const idleMs = ready === 0 && active === 0 && lastSign > -Infinity ? now - lastSign : null
  return {
    loop,
    project,
    ...(routines !== undefined && { routine: nextRoutine({ loop, project, runs, routines, now }) }),
    due: due.length > 0,
    starved,
    widen: recent.length === o.widenAfter && recent.every((r) => !r.filed?.length),
    idleMinutes: idleMs === null ? null : Math.floor(idleMs / 60000),
    breach: idleMs !== null && idleMs >= o.idleBreachMs
  }
}

/**
 * Problems with a run record. `stories` is the roadmap the filed work must be in,
 * `earlier` the runs already recorded. Filed work must be new and able to start.
 */
export function validateDiscoveryRun(run, stories, earlier = [], routines) {
  const errors = []
  if (!DISCOVERY_LOOPS.includes(run?.loop)) errors.push(`loop must be one of: ${DISCOVERY_LOOPS.join(', ')}`)
  if (!isText(run?.project)) errors.push('project is required')
  if (!Array.isArray(run?.looked) || !run.looked.length || !run.looked.every(isText)) errors.push('looked must list what was examined')
  if (run?.routine != null) {
    if (!isText(run.routine)) errors.push('routine must be a non-blank id')
    else {
      if (!(routines ?? loadRoutines()).some((r) => r?.id === run.routine && r?.loop === run.loop)) {
        errors.push(`routine ${run.routine} is not a routine of ${run.loop}`)
      }
    }
  }
  if (!Array.isArray(run?.filed)) return [...errors, 'filed must be a list of story ids']
  for (const id of run.filed) {
    const story = stories.find((s) => s.id === id)
    if (!story) errors.push(`${id} is not in the roadmap`)
    else if (!story.contract) errors.push(`${id} has no contract, so it could never start`)
    else if (story.status !== 'pronta') errors.push(`${id} is ${story.status ?? 'without a status'}, not ready to start`)
    else if (earlier.some((r) => r.filed?.includes(id))) errors.push(`${id} was filed by an earlier run`)
    else {
      const res = admitTask({ ...story.contract, taskId: id })
      if (res.action !== 'admit') errors.push(`${id} could not start (${res.action}): ${res.reasons.join('; ')}`)
    }
  }
  if (!run.filed.length && !isText(run.nothingBecause)) errors.push('a run that filed nothing must say why in nothingBecause')
  return errors
}

/** Records a finished run, as the coordinator. */
export function recordDiscovery(dir, run, { stories, token = null, now = () => new Date().toISOString() }) {
  return withStateLock(dir, () => {
    try { assertLease(currentLease(dir), token) } catch (err) { throw new LeaseError(err.message) }
    const errors = validateDiscoveryRun(run, stories, readEvents(statePaths(dir).log).filter((e) => e.type === 'discovery_run'))
    if (errors.length) throw new Error(`invalid discovery run: ${errors.join('; ')}`)
    const { loop, project, routine = null, looked, filed, nothingBecause = null } = run
    return recordEvents(dir, [{ type: 'discovery_run', loop, project, routine, looked, filed, nothingBecause, at: now() }])[0]
  })
}
