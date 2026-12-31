/**
 * Are the outer loops really running, and which errands do they pick? (TM-206)
 *
 * The health reading is read-only, from the event log (only `runTakeover`, at the end, starts things). Lateness comes from when a loop should have run,
 * never from its last result, so a loop that silently stopped does not look healthy.
 * A loop that leaves no record is `no_record`, and a count nobody gave is unknown: neither is healthy.
 */
import { DISCOVERY_DEFAULTS, DISCOVERY_LOOPS, OUTER_SHARE } from './discovery.mjs'
import { OUTER_LOOP_FSMS } from './loop-fsm.mjs'
import { runHandoff } from './handoff.mjs'
import { resolveOuterLoops } from './outer-loops.mjs'
import { loadRoutines, nextRoutine } from './routines.mjs'

const DAY = 24 * 3600000
const OFFLINE_AFTER = 10 * 60000
const ms = (v) => { const t = new Date(v ?? NaN).getTime(); return Number.isFinite(t) ? t : null }
const filedBy = (e) => (Array.isArray(e.filed) ? e.filed.length : 0)
const usable = (list) => list.filter((e) => e && typeof e === 'object')
const byTime = (a, b) => ms(a.at) - ms(b.at)

/** One entry per run a loop left behind: { at, project, what, filed, found }. `filed` and `found` are null when they do not apply. */
function runsOf(id, events, rituals) {
  const run = (e, what, rest = {}) => ({ at: e.at, project: e.project ?? null, what, filed: null, found: null, ...rest })
  if (id === 'job_shop') return events.filter((e) => e.type === 'task_dispatched').map((e) => run(e, e.taskId ?? e.id ?? null))
  if (id === 'planning_rituals') return rituals.map((r) => run(r, r.type ?? null))
  if (!DISCOVERY_LOOPS.includes(id)) return []
  return events.filter((e) => e.type === 'discovery_run' && e.loop === id)
    .map((e) => run(e, e.routine ?? null, { filed: filedBy(e), found: filedBy(e) > 0 }))
}

/** Why a loop is right not to run now, or null. The same rules `nextDiscovery` applies. */
function holding(id, { mode, ready, priorityReady, outerShare }) {
  if (id === 'job_shop') return ready === 0 ? 'nothing is ready to start' : null
  if (!DISCOVERY_LOOPS.includes(id)) return null
  if (priorityReady === true && typeof outerShare === 'number' && outerShare >= OUTER_SHARE[mode]) return 'priority work is ready, and discovery has used its share of the time'
  return id === 'proactive_horizon' && ready !== null && ready >= DISCOVERY_DEFAULTS.lowWatermark ? 'the queue has enough work' : null
}

/**
 * state: on_time | late (past its time) | overdue (missed a whole turn) | offline | holding | off | no_record.
 * `aliveAt` is the last sign that something is running the loops, null when never seen. When it is given and older than
 * 10 minutes, a loop that would be late or overdue is `offline` instead, and carries `aliveAt`.
 * `rituals` are { at, type, project? }. `ready` and `active` count tasks now, or null when unknown.
 * A loop that may have been waiting until a moment ago is at most `late`, unless `eligibleSince` ({ loop: time }) says since when it could run.
 */
export function loopHealth({ mode = 'balanced', overrides, events = [], rituals = [], ready = null, active = null, priorityReady = false, outerShare = null, eligibleSince = {}, now = Date.now(), windowMs = DAY, keep = 24, aliveAt, panelReports } = {}) {
  const { mode: resolved, loops } = resolveOuterLoops(mode, overrides)
  const offline = aliveAt !== undefined && !(now - ms(aliveAt ?? NaN) <= OFFLINE_AFTER)
  const configured = Object.values(loops)
  if (panelReports) configured.push({ id:'self_reflection', purpose:'Audit recorded ticks and work',
    intervalSec:OUTER_LOOP_FSMS.self_reflection.intervalSec, enabled:true })
  return configured.map(({ id, purpose, enabled, intervalSec }) => {
    const report = panelReports?.[id]
    const samples = Number.isSafeInteger(report) && ['self_reflection','reporting'].includes(id)
      ? [{ at:new Date(report).toISOString(), what:null, project:null, filed:null, found:null }]
      : runsOf(id, usable(events), usable(rituals))
    const runs = samples.filter((r) => ms(r.at) !== null && ms(r.at) <= now).sort(byTime)
    const recent = runs.filter((r) => ms(r.at) > now - windowMs)
    const lastAt = runs.at(-1)?.at ?? null
    const since = ms(eligibleSince?.[id])
    const dueMs = !enabled || lastAt === null ? null : Math.max(ms(lastAt) + intervalSec * 1000, since ?? 0)
    const mayHaveWaited = since === null && (id === 'job_shop' || DISCOVERY_LOOPS.includes(id))
    // Work in progress is the job shop running, however long ago it started.
    const lateMs = enabled && id === 'job_shop' && active > 0 ? 0 : dueMs === null ? null : Math.max(0, now - dueMs)
    const reason = enabled && (panelReports || lateMs !== 0) ? holding(id, { mode: resolved, ready, priorityReady, outerShare }) : null
    const timing = !enabled ? 'off' : reason ? 'holding' : lateMs === null ? 'no_record' : lateMs === 0 ? 'on_time' : mayHaveWaited || lateMs < intervalSec * 1000 ? 'late' : 'overdue'
    const state = offline && (timing === 'late' || timing === 'overdue') ? 'offline' : timing
    return { id, purpose, intervalSec: enabled ? intervalSec : null, state, ...(aliveAt !== undefined && { aliveAt }), reason, lastAt, dueAt: dueMs !== null ? new Date(dueMs).toISOString() : null, lateMs, runsInWindow: panelReports && ['self_reflection','reporting'].includes(id) ? null : recent.length, runs: recent.slice(-keep) }
  })
}

/**
 * Which errands ran, where and how often, against their weight. `unnamed` runs did not say which errand they did and
 * `unknown` ones named one that is not in the catalog: neither counts toward a turn. `next` is whose turn it is, per loop that is on, in
 * the project that loop has left longest.
 */
export function errandRotation({ mode = 'balanced', overrides, events = [], projects = [], routines = loadRoutines(), now = Date.now(), windowMs = 7 * DAY } = {}) {
  const all = usable(events).filter((e) => e.type === 'discovery_run' && ms(e.at) !== null && ms(e.at) <= now).sort(byTime)
  const runs = all.filter((e) => ms(e.at) > now - windowMs)
  const errands = routines.map(({ id, title, loop, weight }) => {
    const mine = runs.filter((e) => e.routine === id && e.loop === loop)
    const byProject = Object.fromEntries(projects.map((p) => [p, mine.filter((e) => e.project === p).length]))
    return { id, title, loop, weight, runs: mine.length, byProject, filed: mine.reduce((n, e) => n + filedBy(e), 0), lastAt: mine.at(-1)?.at ?? null, lastProject: mine.at(-1)?.project ?? null }
  })
  const named = errands.reduce((n, e) => n + e.runs, 0)
  const unnamed = runs.filter((e) => !e.routine).length
  const next = projects.length ? DISCOVERY_LOOPS.filter((id) => resolveOuterLoops(mode, overrides).loops[id].enabled).map((loop) => {
    const last = (p) => Math.max(-Infinity, ...all.filter((e) => e.loop === loop && e.project === p).map((e) => ms(e.at)))
    const project = projects.reduce((best, p) => (last(p) < last(best) ? p : best))
    return { loop, project, routine: nextRoutine({ loop, project, runs: all, routines, now })?.id ?? null }
  }) : []
  return { runs: runs.length, unnamed, unknown: runs.length - named - unnamed, covered: errands.filter((e) => e.runs).length, total: errands.length, errands, next }
}

/* ---- Takeover checklist (TM-221) ---- */
const within = (limit, work) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`did not answer in ${limit} ms`)), limit)
  Promise.resolve().then(work).then(resolve, reject).finally(() => clearTimeout(timer))
})

// An `aliveAt` left undefined is no sign of life, the same as none at all.
const noSignIsNull = (input) => ({ ...input, aliveAt: input?.aliveAt ?? null })

/**
 * Turns the outer loops back on for the new coordinator, then checks them. deps (all injected):
 *   startSchedule({ handoffId, harness, sessionId }), startWatcher(same)  must be safe to repeat and throw when they cannot start
 *   readLoops() -> the `loopHealth` input; without `aliveAt` nothing counts as seen running
 * It never throws, since the role has already moved: what failed is in `warnings`.
 * `checked: false` means the loops could not be read, which is not the same as healthy.
 */
export async function takeoverChecklist({ deps, handoffId = null, harness, sessionId = null, timeoutMs = 60000 }) {
  const warnings = []
  const attempt = async (what, work) => {
    try { return { ok: true, value: await within(timeoutMs, work) } } catch (err) {
      warnings.push(`${what} failed: ${err?.message || err}`)
      return { ok: false }
    }
  }
  const target = { handoffId, harness, sessionId }
  const schedule = await attempt('starting the schedule', () => deps.startSchedule(target))
  const watcher = await attempt('starting the watcher', () => deps.startWatcher(target))
  const read = await attempt('checking the outer loops', async () => loopHealth(noSignIsNull(await deps.readLoops())))
  const loops = read.value ?? []
  const problems = loops.filter((l) => l.state === 'offline' || l.state === 'overdue')
    .map(({ id, state, lastAt, dueAt }) => ({ id, state, lastAt, dueAt }))
  for (const p of problems) warnings.push(`outer loop ${p.id} is ${p.state} (last run: ${p.lastAt})`)
  const unrecorded = loops.filter((l) => l.state === 'no_record').map((l) => l.id)
  return { schedule: schedule.ok, watcher: watcher.ok, checked: read.ok, problems, unrecorded, warnings }
}

/**
 * `runHandoff` followed by the checklist, once the role has really moved (not for a rehearsal, a pause or a failure).
 * It runs after the drain, so stopping the old watchers cannot stop the new ones. The result gains `loops`
 * and its warnings, also logged as a `handoff_loops` event.
 */
export async function runTakeover({ deps, timeoutMs, ...handoff }) {
  const result = await runHandoff(handoff)
  if (result.status !== 'concluded' || handoff.rehearsal) return result
  const { id, to, emit } = handoff
  const loops = await takeoverChecklist({ deps, handoffId: id, harness: to, sessionId: result.sessionId ?? null, timeoutMs })
  const warnings = [...result.warnings, ...loops.warnings]
  try { emit({ type: 'handoff_loops', id, ...loops }) } catch (err) { warnings.push(`the loop report was not logged: ${err?.message || err}`) }
  return { ...result, warnings, loops }
}
