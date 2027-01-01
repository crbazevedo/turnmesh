import { admitTask } from './contract.mjs'
import { planningEntry, planSlots, usableSlots } from './slots.mjs'
import { distinctRoster, rosterKey, planMultiHarnessDispatch } from './dispatch-policy.mjs'
import { commitReview } from './external-review.mjs'
import { triageReview } from './review.mjs'

/**
 * Sorts open reviews into findings to fix (proven) and to check first. A review
 * that cannot be read is never an approval, so it goes to the second group.
 */
function readReviews(reviews) {
  const fix = []
  const verify = []
  for (const r of reviews) {
    let t
    try {
      if (!Array.isArray(r?.findings)) throw new Error('findings must be an array')
      t = triageReview(r.findings, { criteria: r.criteria ?? [], results: r.results ?? {} })
    } catch (err) {
      verify.push({ taskId: r?.taskId ?? null, findings: [], problem: err.message })
      continue
    }
    if (t.fix.length) fix.push({ taskId: r.taskId ?? null, findings: t.fix.map((f) => f.id) })
    else if (t.verify.length) verify.push({ taskId: r.taskId ?? null, findings: t.verify.map((f) => f.id) })
  }
  return { fix, verify }
}

export function countOutstanding(load, activeTasks, externalReviewers, events, now) {
  // Count each pending review once even if its PR disappeared or moved in the list.
  // Mirror an active task only on an exact repository, PR, commit and reviewer match.
  const requestKey = row => JSON.stringify([row.repo, String(row.pr), row.commit])
  for (const id of ['openrouter', 'github']) {
    if (!externalReviewers.some(r => r?.id === id && Object.hasOwn(r, 'capacity'))) continue
    const mirrored = new Set(activeTasks.filter(t => rosterKey(t?.harness) === id && t.repo && t.pr && t.commit).map(requestKey))
    const pending = new Map()
    for (const e of events) {
      if (e?.reviewer !== id || !e.repo || !e.pr || !e.commit) continue
      const key = requestKey(e)
      if (e.type === 'external_review_completed') pending.delete(key)
      else if (['external_review_requested', 'external_review_waiting', 'outside_review_polled'].includes(e.type))
        pending.set(key, e)
    }
    for (const [key, e] of pending) {
      if (mirrored.has(key)) continue
      const { state } = commitReview(events, e, id, now)
      if (state === 'running' || state === 'collect') load[id] = (load[id] ?? 0) + 1
    }
  }
}

/**
 * For each pull request waiting for a review: the findings an outside reviewer
 * already gave on its commit, or the outside request that is due now. Without a
 * commit, or without the harnesses' live state, nothing new is sent.
 */
function outsideReviews({ pullRequests, externalReviewers, reviewEvents, harnesses }, activeTasks, now) {
  const reviews = [], requests = []
  const list = (v) => (Array.isArray(v) ? v : [])
  const fleet = Object.fromEntries(Object.entries(harnesses ?? {}).map(([id, h]) => {
    const { slots } = usableSlots(h, now)
    return [id, planningEntry(id, h, slots)]
  }))
  const load = Object.create(null)
  for (const t of activeTasks) if (t?.harness) load[t.harness] = (load[t.harness] ?? 0) + 1
  countOutstanding(load, activeTasks, list(externalReviewers), list(reviewEvents), now)
  const seen = new Set()
  for (const p of list(pullRequests)) {
    if (!p?.repo || !p.pr || !p.commit || seen.has(`${p.repo}#${p.pr}`)) continue
    seen.add(`${p.repo}#${p.pr}`)
    const target = { repo: p.repo, pr: p.pr, commit: p.commit }
    const outside = list(externalReviewers).filter((r) => r?.id && r.reason !== 'disabled' && r.enabled !== false && r.available === true &&
      (!Object.hasOwn(r, 'capacity') || (Number.isSafeInteger(r.capacity) && r.capacity > 0)) &&
      !(r.promoCredits && ['L', 'XL'].includes(String(p.effort).toUpperCase()) && p.allowPromoOverride !== true) &&
      (!Object.hasOwn(r, 'roles') || (Array.isArray(r.roles) && r.roles.includes('review'))))
    const states = ['openrouter', 'github'].map((id) => ({ id, ...commitReview(list(reviewEvents), p, id, now) }))
    const done = states.find((s) => s.state === 'done')
    if (done) {
      reviews.push({ taskId: p.taskId ?? `${p.repo}#${p.pr}`, findings: done.review.findings, criteria: p.criteria, results: p.results })
      continue
    }
    if (states.some((s) => s.state === 'running')) continue
    const collect = states.find((s) => s.state === 'collect')
    if (collect) {
      if (outside.some((r) => r.id === collect.id)) requests.push({ ...target, reviewer: collect.id, collect: true })
      continue
    }
    // A busy free model is waited for, not replaced by a reviewer that may charge.
    if (states[0].state === 'later' && outside.some((r) => r.id === 'openrouter' && r.available)) continue
    if (!harnesses || !p.authorHarness) continue
    const due = outside.filter((r) => states.some((s) => s.id === r.id && s.state === 'due'))
    const sent = (id) => requests.filter((q) => q.reviewer === id && !q.collect).length
    const [pick] = planMultiHarnessDispatch([{ id: `${p.repo}#${p.pr}`, kind: 'review', authorHarness: p.authorHarness,
      effort: p.effort, allowPromoOverride: p.allowPromoOverride === true }], {
      fleet, initialLoad: { ...load, openrouter: (load.openrouter ?? 0) + sent('openrouter'), github: (load.github ?? 0) + sent('github') }, externalReviewers: due.map(r =>
        ({ ...r, usedToday: (r.usedToday ?? 0) + sent(r.id) }))
    }).assignments
    if (!pick) continue
    if (pick.external) requests.push({ ...target, reviewer: pick.harness })
    else load[pick.harness] = (load[pick.harness] ?? 0) + 1 // a main reviewer's slot is taken by this one
  }
  return { reviews, requests }
}

/** Picks the first ready task that may start now, and explains why the others may not. */
function admitReady(readyTasks, activeTasks, { requireContracts, limits }) {
  const active = activeTasks.map((t) => ({ ...t?.contract, taskId: t?.id, project: t?.project ?? t?.contract?.project }))
  const held = []
  for (const task of readyTasks) {
    if (task.contract === undefined && !requireContracts) {
      if (!active.length) return { task, held }
      continue // optional contracts, but nothing undeclared may start beside running work
    }
    let res
    try {
      res = admitTask({ ...task.contract, taskId: task.id, project: task.project ?? task.contract?.project }, { active, limits })
    } catch (err) {
      res = { action: 'clarify', reasons: [err.message] } // unusable limits hold the task, not the loop
    }
    if (res.action === 'admit') return { task, held }
    held.push({ taskId: task.id, action: res.action, reasons: res.reasons })
  }
  return { task: null, held }
}

/**
 * Deterministic TurnMesh always-on loop policy.
 *
 * Eliminates ad-hoc reactions, stale active work, and silent idle loops by
 * evaluating live signals in a strict, total priority order.
 *
 * With contracts, a second task may start beside a running one (`maxActive`)
 * when their write scopes are declared and do not overlap. Scopes of tasks with
 * a different `project` never overlap; a task without one is compared with all.
 *
 * `retroDue` (true or false, from ritualsDue) says whether finished work awaits a
 * retro. Without it only the time since `lastRetroAt` counts.
 *
 * `discovery` (from nextDiscovery) names the discovery loop to run next. With it
 * the policy never answers that there is nothing to do: an idle queue returns
 * `run_discovery`, and one left idle too long comes back as `idle_breach`. A
 * discovery under way is an active task of kind `discovery`; `maxDiscovery` (1) may run at a time.
 *
 * `pullRequests` waiting for a review ({ repo, pr, commit, authorHarness, taskId?,
 * criteria?, results? }) go outside (`request_external_review`) when no other
 * main harness can review them. This needs `harnesses`, `externalReviewers` (from
 * reviewersNow) and `reviewEvents` (the event log). Findings that come back are
 * triaged like `reviews`: `results` holds what whoever checked them recorded.
 *
 * With `harnesses` (their live state, see planSlots) the policy fills every free
 * slot at once: `fill_slots` names a harness for each task, and a slot left over
 * goes to discovery. Each harness left idle comes with its reason.
 */
export function evaluateLoopPolicy(rawInput = {}) {
  const input = rawInput ?? {}
  const rawNow = input.now
  const now = typeof rawNow === 'string'
    ? (Number.isFinite(Date.parse(rawNow)) ? Date.parse(rawNow) : Date.now())
    : (Number.isFinite(rawNow) ? rawNow : Date.now())
  const panelOk = input.panelOk !== false
  const triageIssues = Number(input.triageIssues ?? 0)
  const failedCi = Array.isArray(input.failedCi) ? input.failedCi : []
  const activeTasks = Array.isArray(input.activeTasks) ? input.activeTasks : []
  const runningIds = new Set(activeTasks.map((t) => t?.id))
  const readyTasks = (Array.isArray(input.readyTasks) ? input.readyTasks : []).filter((t) => t?.id && !runningIds.has(t.id))
  // Anything that isn't a list is one unreadable review, not "no reviews".
  const reviews = Array.isArray(input.reviews) ? input.reviews : input.reviews == null ? [] : [null]
  const maxActive = Number.isInteger(input.maxActive) ? input.maxActive : 1
  const pendingGates = Number(input.pendingGates ?? 0)
  const lowWatermark = Number(input.lowWatermark ?? 0)
  const lowWatermarkRefill = lowWatermark > 0 && readyTasks.length < lowWatermark
  const staleTaskMs = input.staleTaskMs ?? 10 * 60 * 1000
  const retroIntervalMs = input.retroIntervalMs ?? 60 * 60 * 1000
  const parsedRetro = input.lastRetroAt ? Date.parse(input.lastRetroAt) : 0
  const lastRetroMs = Number.isFinite(parsedRetro) ? parsedRetro : 0

  if (!panelOk) {
    return { action: 'restart_panel', reason: 'panel_down', priority: 1 }
  }
  if (failedCi.length > 0) {
    return { action: 'fix_ci', reason: 'failed_ci', priority: 2, targets: failedCi }
  }
  if (triageIssues > 0) {
    return { action: 'run_triage', reason: 'triage_issues', priority: 3, count: triageIssues }
  }

  const [main, externalReviewers] = distinctRoster(input.harnesses ?? {}, Array.isArray(input.externalReviewers) ? input.externalReviewers : [])
  const harnesses = input.harnesses && main
  const outside = outsideReviews({ ...input, harnesses, externalReviewers }, activeTasks, now)
  const { fix, verify } = readReviews([...reviews, ...outside.reviews])
  if (fix.length > 0) {
    return { action: 'fix_findings', reason: 'proven_findings', priority: 3.5, targets: fix.map((r) => r.taskId), reviews: fix }
  }
  if (verify.length > 0) {
    return { action: 'verify_findings', reason: 'unchecked_findings', priority: 3.6, targets: verify.map((r) => r.taskId), reviews: verify }
  }

  const stale = activeTasks.filter((t) => {
    const rawStarted = t?.started_at ?? t?.dispatchedAt ?? t?.startedAt
    const started = typeof rawStarted === 'string' ? Date.parse(rawStarted) : rawStarted
    if (!Number.isFinite(started)) return true
    return (now - started) > staleTaskMs
  })
  if (stale.length > 0) {
    return { action: 'diagnose_stale', reason: 'stale_active_task', priority: 4, taskIds: stale.map((t) => t?.id ?? null) }
  }
  if (outside.requests.length) {
    return { action: 'request_external_review', reason: 'no_free_reviewer', priority: 4.5, requests: outside.requests }
  }
  const slotInput = { active: activeTasks, harnesses, maxActive, requireContracts: input.requireContracts === true, limits: input.limits ?? {}, now }
  const slots = input.harnesses ? planSlots({ ...slotInput, ready: readyTasks }) : null
  const { task, held } = slots ? { task: null, held: slots.held } : admitReady(readyTasks, activeTasks, { requireContracts: input.requireContracts === true, limits: input.limits ?? {} })
  const heldInfo = { ...(held.length ? { held } : {}), ...(slots ? { idle: slots.idle } : {}) }
  const discovery = input.discovery ?? null
  const discover = (reason, priority) => ({ action: 'run_discovery', reason, priority, loop: discovery.loop, project: discovery.project, ...(discovery.routine ? { routine: discovery.routine } : {}), widen: discovery.widen === true, idleMinutes: discovery.idleMinutes ?? null })
  if (slots) {
    if (slots.assignments.length) return { action: 'fill_slots', reason: 'free_slots', priority: 5, assignments: slots.assignments, ...heldInfo }
    const looking = activeTasks.filter((t) => t?.kind === 'discovery').length
    if (discovery && looking < (input.maxDiscovery ?? 1)) {
      // Reading and reporting writes nothing, so it can run beside anything.
      const kind = discovery.loop === 'proactive_horizon' ? 'research' : 'audit'
      const contract = { doneCriteria: [{ id: 'C1', text: 'the run is recorded' }], writeScope: [], size: { files: 0, lines: 0 } }
      const [pick] = planSlots({ ...slotInput, ready: [{ id: 'discovery', kind, contract }] }).assignments
      if (pick) return { ...discover(discovery.breach ? 'idle_breach' : 'idle_slots', 5.2), harness: pick.harness, ...heldInfo }
    }
    if (!activeTasks.length && held.every((h) => h.capacity) && (held.length || !slots.free)) return { action: 'wait_capacity', reason: 'no_usable_harness', priority: 5.4, ...heldInfo }
  }
  if (activeTasks.length > 0) {
    // Beside running work, only a declared, non-overlapping scope may start.
    if (activeTasks.length < maxActive && task) {
      return { action: 'dispatch_ready', reason: 'parallel_scope_free', priority: 5, taskId: task.id, ...heldInfo }
    }
    // With a free slot, looking ahead does not wait for the running task.
    if (activeTasks.length < maxActive && discovery?.due && !activeTasks.some((t) => t?.kind === 'discovery')) return { ...discover('discovery_due', 5), ...heldInfo }
    return { action: 'monitor_active', reason: 'active_work', priority: 5, count: activeTasks.length, ...heldInfo, ...(lowWatermarkRefill ? { lowWatermarkRefill: true } : {}) }
  }
  // Looking ahead before the last ready task is taken is what keeps the queue from running dry.
  if (discovery?.due) return { ...discover(discovery.breach ? 'idle_breach' : 'discovery_due', 5.5), ...heldInfo }
  if (task) {
    return { action: 'dispatch_ready', reason: 'ready_tasks', priority: 6, taskId: task.id, ...heldInfo, ...(lowWatermarkRefill ? { lowWatermarkRefill: true } : {}) }
  }
  if (held.length > 0) {
    // Nothing is running, so every held task needs a contract or a split before it can start.
    const first = held.find((h) => !h.capacity) ?? held[0]
    return { action: 'prepare_task', reason: first.action === 'split' ? 'task_too_big' : 'contract_incomplete', priority: 6.5, taskId: first.taskId, held }
  }
  if (discovery?.breach) return discover('idle_breach', 6.8)
  if (typeof input.retroDue === 'boolean' ? input.retroDue : now - lastRetroMs >= retroIntervalMs) {
    return { action: 'run_retro', reason: 'retro_due', priority: 7 }
  }
  if (discovery) return discover('queue_low', 7.5)
  if (pendingGates > 0 && input.allowProactive === false) {
    return { action: 'await_gate', reason: 'pending_gates', priority: 8, count: pendingGates }
  }
  return pendingGates > 0
    ? { action: 'trigger_proactive', reason: 'idle_with_pending_gates', priority: 9, pendingGates, ...(lowWatermarkRefill ? { lowWatermarkRefill: true } : {}) }
    : { action: 'trigger_proactive', reason: 'idle_empty_backlog', priority: 9, ...(lowWatermarkRefill ? { lowWatermarkRefill: true } : {}) }
}
