/**
 * Optional TurnMesh Intake Module & Causal Roadmap Impact Engine.
 *
 * Runs decoupled from the fast execution loop:
 *  1. Pre-discovery qualifies an initiative into a structured IntakeProposal.
 *  2. TurnMesh Core calls assessRoadmapImpact() to compute topological ETAs,
 *     dependency ripples, and honest deadline risks BEFORE committing.
 *  3. An explicit priority gate captures the user's decision and propagates
 *     changes causally across the roadmap (preserving total effort on split).
 *  4. When the backlog is empty and triage is clean, shouldTriggerProactive()
 *     signals a proactive research agent to propose next-horizon initiatives.
 */

import { requirePurpose } from './purpose.mjs'
import { renderBacklogMarkdown, validateRoadmap } from './roadmap.mjs'

const EFFORT_DAYS = { S: 0.5, M: 1.5, L: 3 }
const PRIORITY_RANK = { P0: 0, P1: 1, P2: 2, P3: 3 }
const VALID_CRITICALITY = new Set(['critical', 'high', 'normal', 'low'])

function assertNonEmptyString(val, name) {
  if (typeof val !== 'string' || !val.trim()) throw new TypeError(`${name} must be a non-empty string`)
  return val.trim()
}

function nextOrder(items) {
  let max = -1
  for (const item of items) {
    if (Number.isFinite(item.order) && item.order > max) max = item.order
  }
  return max + 1
}

function parseDeadlineMs(value) {
  if (value == null) return null
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) throw new RangeError(`Invalid deadline timestamp: ${value}`)
  return ms
}

export function createIntakeProposal(input = {}) {
  const id = assertNonEmptyString(input.id, 'id')
  const title = assertNonEmptyString(input.title, 'title')
  const workstream = assertNonEmptyString(input.workstream || 'general', 'workstream')
  const effort = Object.hasOwn(EFFORT_DAYS, input.effort) ? input.effort : 'M'
  const priority = Object.hasOwn(PRIORITY_RANK, input.priority) ? input.priority : 'P1'
  const criticality = VALID_CRITICALITY.has(input.criticality) ? input.criticality : 'normal'
  const source = input.source === 'proactive_agent' ? 'proactive_agent' : 'user'
  const dependsOn = Array.isArray(input.dependsOn) ? [...new Set(input.dependsOn.filter(Boolean))] : []
  const acceptanceCriteria = Array.isArray(input.acceptanceCriteria) ? input.acceptanceCriteria.filter(Boolean) : []
  const deadline = typeof input.deadline === 'string' && input.deadline.trim() ? input.deadline.trim() : null
  if (deadline !== null) parseDeadlineMs(deadline)

  return Object.freeze({
    id,
    title,
    workstream,
    effort,
    effortDays: EFFORT_DAYS[effort],
    priority,
    criticality,
    source,
    summary: typeof input.summary === 'string' ? input.summary.trim() : '',
    specRef: typeof input.specRef === 'string' ? input.specRef.trim() : null,
    dependsOn,
    acceptanceCriteria,
    deadline,
    status: 'qualified',
    createdAt: input.createdAt || new Date().toISOString()
  })
}

/**
 * Computes sequential global-capacity ETAs respecting DAG dependencies via
 * Kahn's topological sort with priority + order tie-breaking. Rejects unknown
 * dependency ids and dependency cycles explicitly.
 */
function scheduleMilestones(items, capacityPerDay = 1) {
  const cap = Math.max(0.1, Number(capacityPerDay) || 1)
  const byId = new Map()
  for (const item of items) {
    if (byId.has(item.id)) throw new RangeError(`Duplicate milestone id: ${item.id}`)
    byId.set(item.id, item)
  }

  const isDone = (item) => item.status === 'concluida' || item.status === 'arquivada'
  const inDegree = new Map()
  const dependents = new Map()
  for (const item of items) {
    inDegree.set(item.id, 0)
    dependents.set(item.id, [])
  }

  for (const item of items) {
    for (const dep of item.dependsOn || []) {
      if (!byId.has(dep)) throw new RangeError(`Unknown dependency '${dep}' referenced by '${item.id}'`)
      if (isDone(byId.get(dep))) continue // nothing left to wait for
      inDegree.set(item.id, inDegree.get(item.id) + 1)
      dependents.get(dep).push(item.id)
    }
  }

  const cmp = (aId, bId) => {
    const a = byId.get(aId)
    const b = byId.get(bId)
    return (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2) ||
      (a.order ?? 0) - (b.order ?? 0)
  }

  const ready = []
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) ready.push(id)
  }

  const finishDay = new Map()
  let cursor = 0
  let visited = 0

  while (ready.length > 0) {
    ready.sort(cmp)
    const id = ready.shift()
    const item = byId.get(id)
    const depEnd = (item.dependsOn || []).reduce((max, dep) => Math.max(max, finishDay.get(dep) ?? 0), 0)
    const start = Math.max(cursor, depEnd)
    // Finished work takes no time and ended before today, so nothing new can move it.
    const duration = (item.effortDays ?? (Object.hasOwn(EFFORT_DAYS, item.effort) ? EFFORT_DAYS[item.effort] : 1)) / cap
    const end = isDone(item) ? 0 : Number((start + duration).toFixed(2))
    finishDay.set(id, end)
    if (!isDone(item)) cursor = end
    visited += 1

    for (const child of dependents.get(id)) {
      const nextDeg = inDegree.get(child) - 1
      inDegree.set(child, nextDeg)
      if (nextDeg === 0) ready.push(child)
    }
  }

  if (visited !== items.length) {
    throw new RangeError('Cyclic dependency detected in roadmap')
  }
  return finishDay
}

/**
 * Simulates injecting a qualified proposal into the current roadmap and reports
 * every causal ETA shift, deadline risk (including the proposal's own deadline),
 * and recommended priority gate.
 */
export function assessRoadmapImpact(proposal, roadmap = [], { capacityPerDay = 1, now: rawNow = Date.now() } = {}) {
  const now = typeof rawNow === 'string'
    ? (Number.isFinite(Date.parse(rawNow)) ? Date.parse(rawNow) : Date.now())
    : (Number.isFinite(rawNow) ? rawNow : Date.now())
  const indexed = roadmap.map((m, i) => ({ ...m, order: Number.isFinite(m.order) ? m.order : i }))
  if (indexed.some((m) => m.id === proposal.id)) {
    throw new RangeError(`Duplicate milestone id: ${proposal.id}`)
  }
  const before = scheduleMilestones(indexed, capacityPerDay)

  const injected = { ...proposal, order: nextOrder(indexed) }
  const after = scheduleMilestones([...indexed, injected], capacityPerDay)

  const shifted = []
  const deadlineRisks = []
  for (const item of indexed) {
    const prevDays = before.get(item.id) ?? 0
    const nextDays = after.get(item.id) ?? 0
    const deltaDays = Number((nextDays - prevDays).toFixed(2))
    if (deltaDays > 0) {
      shifted.push({
        id: item.id,
        title: item.title,
        priority: item.priority,
        previousEtaDays: prevDays,
        newEtaDays: nextDays,
        deltaDays
      })
    }
    if (item.deadline && deltaDays > 0) {
      const deadlineDays = (parseDeadlineMs(item.deadline) - now) / 86400000
      if (nextDays > deadlineDays) {
        deadlineRisks.push({
          id: item.id,
          title: item.title,
          deadline: item.deadline,
          projectedEtaDays: nextDays,
          slipDays: Number((nextDays - deadlineDays).toFixed(2))
        })
      }
    }
  }

  if (proposal.deadline) {
    const propEta = after.get(proposal.id)
    const propDeadlineDays = (parseDeadlineMs(proposal.deadline) - now) / 86400000
    if (propEta > propDeadlineDays) {
      deadlineRisks.push({
        id: proposal.id,
        title: proposal.title,
        deadline: proposal.deadline,
        projectedEtaDays: propEta,
        slipDays: Number((propEta - propDeadlineDays).toFixed(2))
      })
    }
  }

  const criticalImpacts = []
  for (const item of indexed) {
    if (item.criticality !== 'critical') continue
    const shift = shifted.find((s) => s.id === item.id)
    const risk = deadlineRisks.find((r) => r.id === item.id)
    if (shift || risk) {
      criticalImpacts.push({
        id: item.id,
        title: item.title,
        deltaDays: shift?.deltaDays ?? 0,
        slipDays: risk?.slipDays ?? 0
      })
    }
  }
  const pushback = criticalImpacts.length > 0
  const requiresAck = pushback
  const pushbackReason = pushback
    ? `Inserting ${proposal.id} (${proposal.priority}/${proposal.criticality || 'normal'}) disrupts ${criticalImpacts.length} critical delivery item(s): ${criticalImpacts.map((c) => `${c.id} (+${c.deltaDays}d)`).join(', ')}. Explicit ack required before preempting.`
    : null

  const requiresGate = shifted.length > 0 || deadlineRisks.length > 0 || pushback || proposal.source === 'proactive_agent'
  return {
    proposalId: proposal.id,
    proposalEtaDays: after.get(proposal.id),
    shifted,
    deadlineRisks,
    criticalImpacts,
    pushback,
    requiresAck,
    pushbackReason,
    requiresGate,
    gateOptions: requiresGate
      ? ['accept_reestimate', 'swap_priority', 'split_chunk', 'defer']
      : ['accept_reestimate']
  }
}

/**
 * Applies an explicit gate decision and causally propagates updated ETAs.
 * On split_chunk, preserves total effort by emitting a remainder chunk.
 */
export function applyIntakeDecision(proposal, roadmap = [], decision, { capacityPerDay = 1, ack = false, now = Date.now() } = {}) {
  if (!['accept_reestimate', 'swap_priority', 'split_chunk', 'defer'].includes(decision)) {
    throw new RangeError(`Invalid intake decision: ${decision}`)
  }
  const indexed = roadmap.map((m, i) => ({ ...m, order: Number.isFinite(m.order) ? m.order : i }))
  if (decision === 'defer') {
    // The proposal lives only in this event until someone picks it up again.
    return {
      roadmap: indexed.map((m) => ({ ...m })),
      event: { type: 'intake.deferred', proposalId: proposal.id, source: proposal.source, proposal }
    }
  }
  // Push-back guard: disrupting any critical delivery requires explicit user ack
  if (decision === 'swap_priority' && !ack) {
    const check = assessRoadmapImpact({ ...proposal, priority: 'P0' }, indexed, { capacityPerDay, now })
    if (check.requiresAck) {
      throw new RangeError(check.pushbackReason)
    }
  }
  if (indexed.some((m) => m.id === proposal.id)) {
    throw new RangeError(`Duplicate milestone id: ${proposal.id}`)
  }

  const baseOrder = nextOrder(indexed)
  const added = []
  let remainderId = null

  if (decision === 'swap_priority') {
    added.push({ ...proposal, priority: 'P0', order: baseOrder })
  } else if (decision === 'split_chunk') {
    const totalDays = proposal.effortDays ?? (Object.hasOwn(EFFORT_DAYS, proposal.effort) ? EFFORT_DAYS[proposal.effort] : EFFORT_DAYS.M)
    const headDays = Math.min(totalDays, EFFORT_DAYS.S)
    added.push({ ...proposal, effort: 'S', effortDays: headDays, order: baseOrder })
    const remDays = Number((totalDays - headDays).toFixed(2))
    if (remDays > 0) {
      remainderId = `${proposal.id}-rest`
      added.push({
        id: remainderId,
        title: `${proposal.title} (remainder)`,
        workstream: proposal.workstream,
        effort: remDays <= 0.5 ? 'S' : remDays <= 1.5 ? 'M' : 'L',
        effortDays: remDays,
        priority: 'P2',
        source: proposal.source,
        dependsOn: [proposal.id],
        deadline: proposal.deadline,
        status: 'qualified',
        order: baseOrder + 1
      })
    }
  } else {
    added.push({ ...proposal, order: baseOrder })
  }

  const nextItems = [...indexed, ...added]
  const etas = scheduleMilestones(nextItems, capacityPerDay)
  const propagated = nextItems.map((m) => ({ ...m, etaDays: etas.get(m.id) }))

  return {
    roadmap: propagated,
    event: {
      type: 'intake.accepted',
      proposalId: proposal.id,
      decision,
      source: proposal.source,
      proposalEtaDays: etas.get(proposal.id),
      ...(remainderId ? { remainderId, remainderEtaDays: etas.get(remainderId) } : {})
    }
  }
}

/**
 * Applies an approved IntakeProposal directly to a first-class roadmap.json
 * document, validates invariants, and returns the derived BACKLOG.md view.
 */
export function applyProposalToRoadmap(doc, proposal, decision = 'accept', { milestoneId = null, workstreamId = null, harness = null, kind = 'code', purpose, now = new Date().toISOString() } = {}) {
  const valid = validateRoadmap(doc)
  if (!valid.ok) throw new RangeError(`Invalid roadmap: ${valid.errors.join('; ')}`)
  if (!proposal?.id || !proposal?.title) throw new TypeError('proposal must have id and title')
  if (decision === 'defer') {
    return { doc, markdown: renderBacklogMarkdown(doc), event: { type: 'intake.deferred', proposalId: proposal.id, proposal } }
  }
  const wsId = workstreamId || doc.workstreams.find((w) => w.id === proposal.workstream)?.id || doc.workstreams[0]?.id
  const msId = milestoneId || doc.milestones.find((m) => m.workstreamId === wsId)?.id
  if (!wsId || !msId) throw new RangeError('No target workstream/milestone found in roadmap')
  if (doc.stories.some((s) => s.id === proposal.id)) {
    throw new RangeError(`Duplicate story id in roadmap: ${proposal.id}`)
  }

  const target = { workstreamId: wsId, milestoneId: msId, kind, harness }
  requirePurpose(doc, { proposal, decision, target }, wsId, purpose, now)
  const base = {
    milestoneId: msId,
    workstreamId: wsId,
    kind,
    priority: decision === 'swap_priority' ? 'P0' : (proposal.priority || 'P1'),
    status: 'pronta',
    dependsOn: Array.isArray(proposal.dependsOn) ? proposal.dependsOn.filter((d) => doc.stories.some((s) => s.id === d)) : [],
    ...(harness && { assignment: { harness } }),
    evidence: proposal.specRef || ''
  }

  const added = []
  if (decision === 'split_chunk' && (proposal.effort === 'M' || proposal.effort === 'L')) {
    added.push({ ...base, id: proposal.id, title: proposal.title, effort: 'S' })
    added.push({
      ...base,
      id: `${proposal.id}-rest`,
      title: `${proposal.title} (remainder)`,
      effort: proposal.effort === 'L' ? 'M' : 'S',
      priority: 'P2',
      dependsOn: [proposal.id]
    })
  } else {
    added.push({ ...base, id: proposal.id, title: proposal.title, effort: proposal.effort || 'M' })
  }

  const nextDoc = { ...doc, updatedAt: now, stories: [...doc.stories, ...added] }
  const nextValid = validateRoadmap(nextDoc)
  if (!nextValid.ok) throw new RangeError(`Resulting roadmap invalid: ${nextValid.errors.join('; ')}`)

  return {
    doc: nextDoc,
    markdown: renderBacklogMarkdown(nextDoc),
    event: { type: 'intake.applied_to_roadmap', proposalId: proposal.id, addedIds: added.map((s) => s.id), decision }
  }
}

/**
 * Decides whether TurnMesh should wake a proactive horizon/research agent
 * instead of sitting idle with an empty backlog and clean triage.
 * Pending user gates never block the rest of the queue or proactive work.
 */
export function shouldTriggerProactive(state = {}, options = {}) {
  const tasks = state.tasks || []
  const triageIssues = state.triageIssues ?? 0
  const ready = tasks.filter((t) => t.status === 'pronta').length
  const active = tasks.filter((t) => ['despachada', 'em_curso', 'revisao', 'integracao'].includes(t.status)).length
  const pendingGates = options.pendingIntakeGates ?? 0
  const lowWatermark = options.lowWatermark ?? 0

  if (triageIssues > 0) return { trigger: false, reason: 'triage_active' }
  if (lowWatermark > 0 && ready > 0 && ready <= lowWatermark) {
    return { trigger: true, reason: 'below_low_watermark', ready, lowWatermark }
  }
  if (ready > 0 || active > 0) return { trigger: false, reason: 'work_in_progress' }
  return pendingGates > 0
    ? { trigger: true, reason: 'idle_with_pending_gates', pendingGates }
    : { trigger: true, reason: 'idle_empty_backlog' }
}

/**
 * Selects which projects should receive proactive `research_only` runs in
 * parallel, ranked by cross-project priority (`P0`..`P3`). Projects that still
 * have ready/active work are skipped unless `includeActive: true`.
 */
export function selectNextResearchProjects(projects = [], stories = [], { maxParallel = 2, includeActive = false } = {}) {
  const safeProjects = Array.isArray(projects) ? projects : []
  const safeStories = Array.isArray(stories) ? stories : []
  const candidates = []

  for (const p of safeProjects) {
    if (!p?.id) continue
    const pStories = safeStories.filter((s) => (s.project || s.workstreamProject) === p.id)
    const active = pStories.filter((s) => ['despachada', 'em_curso', 'revisao', 'integracao'].includes(s.status)).length
    const ready = pStories.filter((s) => s.status === 'pronta').length
    if (!includeActive && (active > 0 || ready > 0)) continue
    candidates.push({
      id: p.id,
      name: p.name || p.id,
      priority: p.priority || 'P2',
      criticality: p.criticality || 'normal',
      active,
      ready,
      reason: active === 0 && ready === 0 ? 'empty_project_backlog' : 'parallel_horizon_refresh'
    })
  }

  candidates.sort((a, b) => (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2) || a.name.localeCompare(b.name))
  return candidates.slice(0, Math.max(1, maxParallel))
}

const BUG_SEVERITY = {
  sev0: { priority: 'P0', criticality: 'critical', rank: 0 },
  sev1: { priority: 'P0', criticality: 'high', rank: 1 },
  sev2: { priority: 'P1', criticality: 'normal', rank: 2 },
  sev3: { priority: 'P2', criticality: 'low', rank: 3 }
}

function normalizeBugSeverity(raw) {
  const s = String(raw || '').trim().toLowerCase()
  if (Object.hasOwn(BUG_SEVERITY, s)) return s
  const m = s.match(/^s([0-3])$/)
  if (m) return `sev${m[1]}`
  return 'sev2'
}

/**
 * Creates a structured, first-class Bug Report for TurnMesh bug intake & triage.
 */
export function createBugReport(input = {}) {
  const id = assertNonEmptyString(input.id, 'id')
  const title = assertNonEmptyString(input.title, 'title')
  const project = assertNonEmptyString(input.project || 'turnmesh', 'project')
  const severity = normalizeBugSeverity(input.severity)
  const meta = BUG_SEVERITY[severity]
  const githubIssueUrl = typeof input.githubIssueUrl === 'string' && /^https?:\/\//i.test(input.githubIssueUrl)
    ? input.githubIssueUrl
    : null

  return Object.freeze({
    id,
    title,
    project,
    kind: 'bug',
    severity,
    priority: meta.priority,
    criticality: meta.criticality,
    reproSteps: Array.isArray(input.reproSteps) ? input.reproSteps.filter(Boolean) : [],
    expected: typeof input.expected === 'string' ? input.expected.trim() : '',
    actual: typeof input.actual === 'string' ? input.actual.trim() : '',
    evidence: Array.isArray(input.evidence) ? input.evidence.filter(Boolean) : [],
    environment: typeof input.environment === 'string' ? input.environment : 'local',
    githubIssueUrl,
    status: 'triaged',
    escalateImmediate: severity === 'sev0' || severity === 'sev1',
    createdAt: input.createdAt || new Date().toISOString()
  })
}

/**
 * Sorts bug reports by severity rank, then critical/project tie-breaking.
 */
export function prioritizeBugs(bugs = []) {
  return [...(Array.isArray(bugs) ? bugs : [])]
    .filter((b) => b && b.id)
    .sort((a, b) =>
      (BUG_SEVERITY[a.severity]?.rank ?? 2) - (BUG_SEVERITY[b.severity]?.rank ?? 2) ||
      String(a.id).localeCompare(String(b.id))
    )
}
