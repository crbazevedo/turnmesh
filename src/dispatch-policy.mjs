/**
 * Deterministic Resource-Aware & Complexity-Aware Multi-Harness Dispatcher (`TM-085`).
 *
 * Exists specifically so coordination survives context compaction: instead of
 * relying on prompt memory to delegate to Claude / Grok / Gemini / Muse,
 * coordinators call `planMultiHarnessDispatch()` (`turnmesh dispatch-plan`) to
 * get an exact, repeatable, load-balanced assignment matrix.
 */

import { ACTIVE, lastSign } from './triage.mjs'

export const DEFAULT_HARNESS_FLEET = Object.freeze({
  antigravity: { enabled: true, roles: ['code', 'ui', 'review', 'meta', 'audit'], model: 'default', promoCredits: false, capacity: 3 },
  claude: { enabled: true, roles: ['review', 'spec', 'code', 'architecture', 'audit'], model: 'claude-sonnet', promoCredits: false, capacity: 2 },
  grok: { enabled: true, roles: ['review', 'audit', 'code'], model: 'gpt-6.3-astra', promoCredits: true, capacity: 2 },
  gemini: { enabled: true, roles: ['research', 'image', 'eval'], model: 'gemini', promoCredits: false, capacity: 2 },
  muse: { enabled: true, roles: ['personal', 'email', 'calendar', 'comms'], model: 'muse', promoCredits: false, capacity: 1 },
  codex: { enabled: false, roles: ['code', 'review'], model: 'codex', promoCredits: false, capacity: 0 }
})

const PERSONAL_KINDS = new Set(['personal', 'email', 'calendar', 'comms', 'message'])
const RESEARCH_KINDS = new Set(['research', 'image', 'eval', 'meta_research'])
const PROMO_EFFORTS = new Set(['S', 'M'])
const HIGH_EFFORTS = new Set(['L', 'XL'])

function scoreHarnessForTask(harnessId, meta, task, activeLoad) {
  if (meta?.enabled !== true || meta.available === false ||
      !Number.isSafeInteger(meta.capacity) || meta.capacity <= 0) return -Infinity
  const load = activeLoad[harnessId] || 0
  if (load >= meta.capacity) return -Infinity

  const kind = String(task.kind || task.taskType || 'code').toLowerCase()
  const effort = String(task.effort || 'S').toUpperCase()
  if (!Array.isArray(meta.roles) || !meta.roles.includes(kind)) return -Infinity
  const isHighEffort = HIGH_EFFORTS.has(effort)
  const isPromoEligible = PROMO_EFFORTS.has(effort)

  if (meta.promoCredits && isHighEffort && !task.allowPromoOverride) return -Infinity
  if (meta.promoCredits && isHighEffort && typeof task.allowPromoOverride !== 'boolean') return -Infinity

  // Hard capability boundaries
  if (PERSONAL_KINDS.has(kind)) {
    return harnessId === 'muse' ? 100 - load * 10 : -Infinity
  }
  if (harnessId === 'muse') return -Infinity
  if (RESEARCH_KINDS.has(kind)) {
    if (harnessId === 'gemini') return 100 - load * 10
    if (harnessId === 'antigravity') return 60 - load * 15
    if (harnessId === 'claude') return 20 - load * 15 // when nobody else can
    return -Infinity
  }
  if (harnessId === 'gemini') return -Infinity

  // Coding / review / spec / audit harnesses
  let score = 50
  if (meta.roles.includes(kind)) score += 20
  if (isHighEffort && harnessId === 'claude') score += 30
  if ((kind === 'review' || kind === 'audit') && task.authorHarness && harnessId !== task.authorHarness) score += 90
  if (meta.promoCredits && isPromoEligible) score += 10
  // Anti-monopoly fairness: penalize piling onto already-loaded harnesses
  score -= load * 28
  // Spend first where most quota is left.
  if (Number.isFinite(meta.headroomPct)) score += (meta.headroomPct - 50) / 2
  return score
}

/**
 * Deterministically assigns a batch of tasks across the enabled harness fleet,
 * guaranteeing:
 *  - `codex` (or any `enabled: false` harness) is NEVER assigned.
 *  - `gemini` never receives code/review; `muse` only receives personal offload.
 *  - already-assigned tasks (`assignedIds`) are skipped (compaction-safe idempotency).
 *  - reviews/audits prefer a DIFFERENT harness than `task.authorHarness` even under load.
 *  - load spreads across `antigravity`, `claude`, and `grok` (never 100% on one).
 */
export const DEFAULT_PROJECT_WEIGHTS = Object.freeze({
  turnmesh: 2
})

/**
 * Orders tasks via weighted proportional round-robin across projects so a burst
 * of tasks in one project cannot starve sibling projects (Grok semantic RCA fix `TM-090`).
 */
export function orderTasksByProjectWeight(tasks = [], projectWeights = DEFAULT_PROJECT_WEIGHTS) {
  const buckets = new Map()
  for (const t of tasks) {
    const key = String(t.project || 'turnmesh').toLowerCase()
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key).push(t)
  }
  const ordered = []
  let progressed = true
  while (progressed) {
    progressed = false
    for (const [proj, queue] of buckets.entries()) {
      const w = Math.max(1, Number(Object.hasOwn(projectWeights, proj) ? projectWeights[proj] ?? 1 : 1))
      for (let i = 0; i < w && queue.length > 0; i++) {
        ordered.push(queue.shift())
        progressed = true
      }
    }
  }
  return ordered
}

/** Below this share of quota left, a main reviewer is kept for other work when an outside one can review. */
export const REVIEW_PRESSURE_PCT = 25

/** An outside reviewer for this task, when no independent main reviewer has room or quota to spare. Unknown quota is not pressure. */
function outsideReviewer(task, fleet, load, reviewers, sent) {
  const kind = String(task.kind || task.taskType || 'code').toLowerCase()
  if (kind !== 'review' || !task.authorHarness) return null
  const relaxed = Object.entries(fleet).some(([id, meta]) => id !== task.authorHarness && scoreHarnessForTask(id, meta, task, load) > -Infinity && !(Number.isFinite(meta.headroomPct) && meta.headroomPct < REVIEW_PRESSURE_PCT))
  const left = (r) => Number.isFinite(r.dailyLimit) ? r.dailyLimit - (r.usedToday ?? 0) - (sent.get(r.id) ?? 0) : Infinity
  if (relaxed) return null
  const large = HIGH_EFFORTS.has(String(task.effort || 'S').toUpperCase())
  return reviewers.find(r => r?.id && r.enabled !== false && r.available === true &&
    r.id !== task.authorHarness && r.reason !== 'disabled' && left(r) > 0 &&
    (!Object.hasOwn(r, 'roles') || (Array.isArray(r.roles) && r.roles.includes('review'))) &&
    (!Object.hasOwn(r, 'capacity') || (Number.isSafeInteger(r.capacity) && r.capacity > (load[r.id] ?? 0))) &&
    !(r.promoCredits && large && task.allowPromoOverride !== true)) ?? null
}

export const rosterKey = id => String(id ?? '').trim().toLowerCase()
const rosterOf = (fleet, outside) => [...Object.keys(fleet), ...outside.map(r => r?.id)]
const resolveId = (rows, id) => rows.find(r => rosterKey(r) === rosterKey(id)) ?? rosterKey(id)

// Resolve conflicting identities before filtering disabled rows.
export function distinctRoster(fleet, outside) {
  const ids = rosterOf(fleet, outside).map(rosterKey)
  const unique = id => rosterKey(id) && ids.indexOf(rosterKey(id)) === ids.lastIndexOf(rosterKey(id))
  const main = Object.keys(fleet).every(unique) ? fleet : Object.fromEntries(Object.entries(fleet).filter(([id]) => unique(id)))
  return [main, outside.filter(r => unique(r?.id))]
}

export function planMultiHarnessDispatch(tasks = [], { fleet = DEFAULT_HARNESS_FLEET, initialLoad = {}, assignedIds = [], projectWeights = null, externalReviewers = [] } = {}) {
  ;[fleet, externalReviewers] = distinctRoster(fleet, externalReviewers)
  const roster = rosterOf(fleet, externalReviewers)
  const load = Object.create(null)
  for (const [raw, n] of Object.entries(initialLoad)) {
    const id = resolveId(roster, raw)
    load[id] = Number.isSafeInteger(n) && n >= 0 ? (load[id] ?? 0) + n : Number.MAX_SAFE_INTEGER
  }
  const sent = new Map()
  const alreadyAssigned = new Set(assignedIds)
  const orderedTasks = projectWeights ? orderTasksByProjectWeight(tasks, projectWeights) : tasks
  const assignments = []
  const skipped = []
  const unassigned = []

  for (const task of orderedTasks) {
    if (alreadyAssigned.has(task.id)) {
      skipped.push({ taskId: task.id, reason: 'already_assigned' })
      continue
    }
    const outside = outsideReviewer(task, fleet, load, externalReviewers, sent)
    if (outside) {
      alreadyAssigned.add(task.id)
      sent.set(outside.id, (sent.get(outside.id) ?? 0) + 1)
      load[outside.id] = (load[outside.id] || 0) + 1
      assignments.push({ taskId: task.id, harness: outside.id, model: outside.model ?? null, effort: String(task.effort || 'S').toUpperCase(), kind: 'review', score: null, independentReview: true, external: true })
      continue
    }
    let bestId = null
    let bestScore = -Infinity
    for (const [id, meta] of Object.entries(fleet)) {
      const s = scoreHarnessForTask(id, meta, task, load)
      if (s > bestScore) {
        bestScore = s
        bestId = id
      }
    }
    if (!bestId) {
      unassigned.push({ taskId: task.id, reason: 'no_eligible_harness_capacity' })
      continue
    }
    load[bestId] = (load[bestId] || 0) + 1
    alreadyAssigned.add(task.id)
    const meta = fleet[bestId]
    assignments.push({
      taskId: task.id,
      harness: bestId,
      model: meta.model,
      effort: String(task.effort || 'S').toUpperCase(),
      kind: String(task.kind || task.taskType || 'code'),
      score: bestScore,
      independentReview: Boolean(task.authorHarness && bestId !== task.authorHarness)
    })
  }

  return { assignments, skipped, unassigned, finalLoad: { ...load } }
}

/**
 * Pure bridge from live `pointers.json` ({ items: [{ id, harness, status, project, updatedAt? }] })
 * into `{ initialLoad, assignedIds, warnings }` for `planMultiHarnessDispatch()`.
 * Survives context compaction without double-dispatching in-flight work: tasks
 * dispatched, running, in review or in integration all count.
 */
export function deriveDispatchState(pointers, { fleet = DEFAULT_HARNESS_FLEET, externalReviewers = [], includeActive = false, now = Date.now(), staleMs = 7_200_000 } = {}) {
  if (!pointers || !Array.isArray(pointers.items)) {
    throw new Error('deriveDispatchState requires { items: Array }')
  }
  const active = []
  const roster = rosterOf(fleet, externalReviewers)
  const initialLoad = Object.create(null)
  const assignedSet = new Set()
  const warnings = []

  for (const item of pointers.items) {
    if (!item || !ACTIVE.has(item.status) || !item.id) continue
    if (assignedSet.has(item.id)) continue
    assignedSet.add(item.id)

    const harness = resolveId(roster, item.harness)
    if (!roster.includes(harness)) {
      warnings.push({ id: item.id, reason: 'unknown_harness', harness })
      continue
    }

    const tsMs = lastSign(item)
    if (!Number.isFinite(tsMs)) {
      warnings.push({ id: item.id, reason: 'no_timestamp' })
      active.push({ harness, repo: item.repo, pr: item.pr, commit: item.commit })
      initialLoad[harness] = (initialLoad[harness] || 0) + 1
      continue
    }

    if (now - tsMs > staleMs) {
      warnings.push({ id: item.id, reason: 'stale', harness })
      continue
    }

    active.push({ harness, repo: item.repo, pr: item.pr, commit: item.commit })
    initialLoad[harness] = (initialLoad[harness] || 0) + 1
  }

  return { initialLoad: { ...initialLoad }, assignedIds: [...assignedSet], warnings, ...(includeActive && { active }) }
}
