/**
 * Slots (TM-183): every usable harness gets work, and how full they are is measured.
 *
 * A slot is room for one task on one harness. The loop fills all free slots at
 * once instead of naming one task and leaving the choice of harness to memory.
 */
import { admitTask } from './contract.mjs'
import { planMultiHarnessDispatch, rosterKey } from './dispatch-policy.mjs'
import { readResetTime } from './budget.mjs'

/** Below this share of quota a harness finishes what it has and starts nothing new. */
export const QUOTA_RESERVE_PCT = 8

const enabled = h => h.enabled === true || (!Object.hasOwn(h, 'enabled') && !Object.hasOwn(h, 'roles'))

/** How many slots a harness offers now, and why none when it offers none. */
export function usableSlots(harness = {}, now = Date.now()) {
  const none = (reason) => ({ slots: 0, reason })
  if (!enabled(harness)) return none('disabled')
  if (harness.start === 'none') return none('no_way_to_start')
  if (harness.available === false) {
    const back = readResetTime(harness.until)
    if (back === null || back > now) return none('unavailable')
  }
  const left = harness.headroomPct
  // A harness that charges past its plan needs a reading: unknown could mean paid.
  if (harness.billsPastPlan && !Number.isFinite(left)) return none('could_bill')
  if (Number.isFinite(left) && left <= QUOTA_RESERVE_PCT) return none('quota_low')
  return { slots: Number.isInteger(harness.capacity) && harness.capacity > 0 ? harness.capacity : 0, reason: null }
}

// Older managed inventories omit roles. Keep only their previous role set.
// Never infer new managed permissions from changes to illustrative planner entries.
const legacyRoles = {
  antigravity: ['code', 'ui', 'review', 'meta', 'audit'],
  claude: ['review', 'spec', 'code', 'architecture', 'audit'],
  grok: ['review', 'audit', 'code'],
  codex: ['code', 'review'],
  gemini: ['research', 'image', 'eval'],
  muse: ['personal', 'email', 'calendar', 'comms']
}

export function planningEntry(id, state, slots) {
  const fallback = Object.hasOwn(legacyRoles, id) ? [...legacyRoles[id]] : []
  return { enabled: enabled(state) && slots > 0, capacity: slots, headroomPct: state.headroomPct,
    roles: Object.hasOwn(state, 'roles') ? state.roles : fallback,
    promoCredits: state.promoCredits ?? false, model: state.model ?? null }
}

/**
 * One assignment per free slot. `harnesses` maps an id to its live state:
 * { enabled, start, available, until, headroomPct, billsPastPlan, capacity }.
 * Ready tasks keep their order and never share files with running or chosen
 * work. `maxActive` caps the total, for the machine's sake.
 */
export function planSlots({ ready = [], active = [], harnesses = {}, maxActive = Infinity, requireContracts = true, limits = {}, now = Date.now() }) {
  const usable = Object.fromEntries(Object.entries(harnesses).map(([id, h]) => [id, usableSlots(h, now)]))
  const fleet = Object.fromEntries(Object.entries(harnesses).map(([id, h]) =>
    [id, planningEntry(id, h, usable[id].slots)]))
  const ids = new Map(Object.keys(harnesses).map(id => [rosterKey(id), id]))
  const load = Object.create(null)
  for (const task of active) {
    const id = ids.get(rosterKey(task?.harness))
    if (id) load[id] = (load[id] ?? 0) + 1
  }

  const projectOf = (t) => t?.project ?? t?.contract?.project
  const running = active.map((t) => ({ taskId: t?.id, project: projectOf(t), writeScope: t?.contract?.writeScope ?? (t?.kind === 'discovery' ? [] : undefined) }))
  const assignments = []
  const held = []
  let room = maxActive - active.length
  for (const task of ready) {
    if (room <= 0) break
    if (task.contract || requireContracts) {
      const contract = { ...task.contract, taskId: task.id, project: projectOf(task) }
      const verdict = admitTask(contract, { active: running, limits })
      if (verdict.action !== 'admit') { held.push({ taskId: task.id, action: verdict.action, reasons: verdict.reasons }); continue }
    } else if (running.length) {
      held.push({ taskId: task.id, action: 'clarify', reasons: ['without a contract it can only run alone'] })
      continue
    }
    const [pick] = planMultiHarnessDispatch([task], { fleet, initialLoad: load }).assignments
    if (!pick) { held.push({ taskId: task.id, action: 'wait', capacity: true, reasons: ['no free slot on a harness that can do it'] }); continue }
    load[pick.harness] = (load[pick.harness] ?? 0) + 1
    running.push({ taskId: task.id, project: projectOf(task), writeScope: task.contract?.writeScope })
    assignments.push({ taskId: task.id, harness: pick.harness, independentReview: pick.independentReview })
    room -= 1
  }
  const idle = Object.keys(harnesses).flatMap((id) => {
    const { slots, reason } = usable[id]
    if (reason) return [{ harness: id, free: 0, reason }]
    const free = slots - (load[id] ?? 0)
    return free > 0 ? [{ harness: id, free, reason: room > 0 ? 'no_work_for_it' : 'machine_limit' }] : []
  })
  return { assignments, held, idle, free: Math.max(0, Math.min(room, idle.reduce((n, i) => n + i.free, 0))) }
}

const ms = (v) => { const t = new Date(v ?? NaN).getTime(); return Number.isFinite(t) ? t : null }

/**
 * Share of each harness's open slot time that had a task, from the event log.
 * `capacity` maps a harness to its slots. Time it was out of quota is not open.
 * `pct` is null when the capacity is unknown or no slot was ever open.
 */
export function measureUtilization({ events = [], capacity = {}, availability = {}, windowMs = 24 * 3600000, now = Date.now() }) {
  const first = Math.min(...events.map((e) => ms(e.at)).filter((t) => t !== null && t <= now))
  const start = Math.max(now - windowMs, Number.isFinite(first) ? first : now)
  const spans = []
  const open = new Map()
  const end = (id, at) => { const s = open.get(id); if (s) { spans.push({ ...s, to: at }); open.delete(id) } }
  const outages = []
  for (const e of events) {
    const at = ms(e.at)
    if (at === null || at > now) continue
    if (e.type === 'task_dispatched') { end(e.taskId, at); open.set(e.taskId, { harness: e.harness, from: at }) }
    else if (e.type === 'task_completed' || (e.type === 'task_status' && e.status !== 'em_curso')) end(e.taskId, at)
    else if (e.type === 'harness_unavailable') outages.push({ harness: e.harness, from: at, to: readResetTime(e.until) ?? now })
  }
  for (const id of [...open.keys()]) end(id, now)
  for (const [harness, a] of Object.entries(availability)) {
    if (a?.available === false && ms(a.at) !== null) outages.push({ harness, from: ms(a.at), to: readResetTime(a.until) ?? now })
  }

  const harnesses = {}
  let busyAll = 0
  let openAll = 0
  for (const id of new Set([...Object.keys(capacity), ...spans.map((s) => s.harness)])) {
    const mine = spans.filter((s) => s.harness === id)
    const out = outages.filter((o) => o.harness === id)
    const cap = Number.isInteger(capacity[id]) ? capacity[id] : null
    const cuts = [...new Set([start, now, ...[...mine, ...out].flatMap((s) => [s.from, s.to])])].filter((t) => t >= start && t <= now).sort((a, b) => a - b)
    let busy = 0
    let slots = 0
    for (let i = 1; i < cuts.length; i += 1) {
      const [a, b] = [cuts[i - 1], cuts[i]]
      const covers = (s) => s.from <= a && s.to >= b
      const n = mine.filter(covers).length
      // Work that did run proves the slot was open, whatever the record says.
      const can = cap === null ? 0 : out.some(covers) ? Math.min(n, cap) : cap
      slots += can * (b - a)
      busy += (cap === null ? n : Math.min(n, cap)) * (b - a)
    }
    if (cap !== null) { busyAll += busy; openAll += slots }
    harnesses[id] = { capacity: cap, busyMinutes: Math.round(busy / 60000), openMinutes: cap === null ? null : Math.round(slots / 60000), pct: slots > 0 ? Math.round((busy / slots) * 100) : null }
  }
  return { from: new Date(start).toISOString(), to: new Date(now).toISOString(), pct: openAll > 0 ? Math.round((busyAll / openAll) * 100) : null, harnesses }
}
