/**
 * Are the outer loops really running, and which errands do they pick? (TM-206)
 *
 * Read-only, from the event log. Lateness comes from when a loop should have run,
 * never from its last result, so a loop that silently stopped does not look healthy.
 * A loop that leaves no record is `no_record`: that is not the same as healthy.
 */
import { DISCOVERY_DEFAULTS, DISCOVERY_LOOPS, OUTER_SHARE } from './discovery.mjs'
import { resolveOuterLoops } from './outer-loops.mjs'
import { loadRoutines, nextRoutine } from './routines.mjs'

const DAY = 24 * 3600000
const ms = (v) => { const t = new Date(v ?? NaN).getTime(); return Number.isFinite(t) ? t : null }
const byTime = (a, b) => ms(a.at) - ms(b.at)

/** One entry per run a loop left behind: { at, project, what, filed, found }. `filed` and `found` are null when they do not apply. */
function runsOf(id, events, rituals) {
  const run = (e, what, rest = {}) => ({ at: e.at, project: e.project ?? null, what, filed: null, found: null, ...rest })
  if (id === 'job_shop') return events.filter((e) => e.type === 'task_dispatched').map((e) => run(e, e.taskId ?? e.id ?? null))
  if (id === 'planning_rituals') return rituals.map((r) => run(r, r.type ?? null))
  if (!DISCOVERY_LOOPS.includes(id)) return []
  return events.filter((e) => e.type === 'discovery_run' && e.loop === id)
    .map((e) => run(e, e.routine ?? null, { filed: e.filed?.length ?? 0, found: Boolean(e.filed?.length) }))
}

/** Why a loop is right not to run now, or null. The same rules `nextDiscovery` applies. */
function holding(id, { mode, ready, active, outerShare }) {
  if (id === 'job_shop') return ready === 0 ? 'nothing is ready to start' : null
  if (!DISCOVERY_LOOPS.includes(id)) return null
  if (ready > 0 && typeof outerShare === 'number' && outerShare >= OUTER_SHARE[mode]) return 'project work is ready, and discovery has used its share of the time'
  return id === 'proactive_horizon' && ready >= DISCOVERY_DEFAULTS.lowWatermark ? 'the queue has enough work' : null
}

/**
 * state: on_time | late (past its time) | overdue (missed a whole turn) | holding | off | no_record.
 * `rituals` are { at, type, project? }. `ready` and `active` count tasks now.
 */
export function loopHealth({ mode = 'balanced', overrides, events = [], rituals = [], ready = 0, active = 0, outerShare = null, now = Date.now(), windowMs = DAY, keep = 24 } = {}) {
  const { mode: resolved, loops } = resolveOuterLoops(mode, overrides)
  return Object.values(loops).map(({ id, purpose, enabled, intervalSec }) => {
    const runs = runsOf(id, events, rituals).filter((r) => ms(r.at) !== null && ms(r.at) <= now).sort(byTime)
    const recent = runs.filter((r) => ms(r.at) > now - windowMs)
    const lastAt = runs.at(-1)?.at ?? null
    const dueMs = lastAt === null ? null : ms(lastAt) + intervalSec * 1000
    // Work in progress is the job shop running, however long ago it started.
    const lateMs = id === 'job_shop' && active > 0 ? 0 : dueMs === null ? null : Math.max(0, now - dueMs)
    const reason = enabled && lateMs !== 0 ? holding(id, { mode: resolved, ready, active, outerShare }) : null
    const state = !enabled ? 'off' : reason ? 'holding' : lateMs === null ? 'no_record' : lateMs === 0 ? 'on_time' : lateMs < intervalSec * 1000 ? 'late' : 'overdue'
    return { id, purpose, intervalSec: enabled ? intervalSec : null, state, reason, lastAt, dueAt: enabled && dueMs !== null ? new Date(dueMs).toISOString() : null, lateMs, runsInWindow: recent.length, runs: recent.slice(-keep) }
  })
}

/**
 * Which errands ran, where and how often, against their weight. `unnamed` counts runs that did not say which errand they did:
 * they cannot count toward any turn. `next` is whose turn it is, per loop, in the project that loop has left longest.
 */
export function errandRotation({ events = [], projects = [], routines = loadRoutines(), now = Date.now(), windowMs = 7 * DAY } = {}) {
  const all = events.filter((e) => e.type === 'discovery_run' && ms(e.at) !== null && ms(e.at) <= now).sort(byTime)
  const runs = all.filter((e) => ms(e.at) > now - windowMs)
  const errands = routines.map(({ id, title, loop, weight }) => {
    const mine = runs.filter((e) => e.routine === id && e.loop === loop)
    const byProject = Object.fromEntries(projects.map((p) => [p, mine.filter((e) => e.project === p).length]))
    return { id, title, loop, weight, runs: mine.length, byProject, filed: mine.reduce((n, e) => n + (e.filed?.length ?? 0), 0), lastAt: mine.at(-1)?.at ?? null, lastProject: mine.at(-1)?.project ?? null }
  })
  const named = errands.reduce((n, e) => n + e.runs, 0)
  const next = projects.length ? DISCOVERY_LOOPS.map((loop) => {
    const last = (p) => Math.max(-Infinity, ...all.filter((e) => e.loop === loop && e.project === p).map((e) => ms(e.at)))
    const project = projects.reduce((best, p) => (last(p) < last(best) ? p : best))
    return { loop, project, routine: nextRoutine({ loop, project, runs: all, routines, now })?.id ?? null }
  }) : []
  return { runs: runs.length, unnamed: runs.length - named, covered: errands.filter((e) => e.runs).length, total: errands.length, errands, next }
}
