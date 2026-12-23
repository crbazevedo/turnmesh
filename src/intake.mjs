/**
 * Optional TurnMesh Intake Module & Causal Roadmap Impact Engine.
 *
 * Runs decoupled from the fast execution loop:
 *  1. Pre-discovery qualifies an initiative into a structured IntakeProposal.
 *  2. TurnMesh Core calls assessRoadmapImpact() to compute capacity pressure,
 *     dependency ripples, and honest ETA/deadline shifts BEFORE committing.
 *  3. An explicit priority gate captures the user's decision and propagates
 *     changes causally across the roadmap.
 *  4. When the backlog is empty and triage is clean, shouldTriggerProactive()
 *     signals a proactive research agent to propose next-horizon initiatives.
 */

const EFFORT_DAYS = { S: 0.5, M: 1.5, L: 3 }
const PRIORITY_RANK = { P0: 0, P1: 1, P2: 2, P3: 3 }

function assertNonEmptyString(val, name) {
  if (typeof val !== 'string' || !val.trim()) throw new TypeError(`${name} must be a non-empty string`)
  return val.trim()
}

export function createIntakeProposal(input = {}) {
  const id = assertNonEmptyString(input.id, 'id')
  const title = assertNonEmptyString(input.title, 'title')
  const workstream = assertNonEmptyString(input.workstream || 'general', 'workstream')
  const effort = EFFORT_DAYS[input.effort] ? input.effort : 'M'
  const priority = Object.hasOwn(PRIORITY_RANK, input.priority) ? input.priority : 'P1'
  const source = input.source === 'proactive_agent' ? 'proactive_agent' : 'user'
  const dependsOn = Array.isArray(input.dependsOn) ? [...new Set(input.dependsOn.filter(Boolean))] : []
  const acceptanceCriteria = Array.isArray(input.acceptanceCriteria) ? input.acceptanceCriteria.filter(Boolean) : []

  return Object.freeze({
    id,
    title,
    workstream,
    effort,
    effortDays: EFFORT_DAYS[effort],
    priority,
    source,
    summary: typeof input.summary === 'string' ? input.summary.trim() : '',
    specRef: typeof input.specRef === 'string' ? input.specRef.trim() : null,
    dependsOn,
    acceptanceCriteria,
    deadline: typeof input.deadline === 'string' ? input.deadline : null,
    status: 'qualified',
    createdAt: input.createdAt || new Date().toISOString()
  })
}

/**
 * Computes sequential ETAs per workstream (honoring capacityPerDay and DAG deps).
 */
function scheduleMilestones(items, capacityPerDay = 1) {
  const cap = Math.max(0.1, Number(capacityPerDay) || 1)
  const sorted = [...items].sort((a, b) =>
    (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2) ||
    (a.order ?? 0) - (b.order ?? 0)
  )

  const finishDay = new Map()
  let cursor = 0
  for (const item of sorted) {
    const depEnd = (item.dependsOn || []).reduce((max, dep) => Math.max(max, finishDay.get(dep) ?? 0), 0)
    const start = Math.max(cursor, depEnd)
    const duration = (EFFORT_DAYS[item.effort] ?? item.effortDays ?? 1) / cap
    const end = Number((start + duration).toFixed(2))
    finishDay.set(item.id, end)
    cursor = end
  }
  return finishDay
}

/**
 * Simulates injecting a qualified proposal into the current roadmap and reports
 * every causal ETA shift, deadline risk, and recommended priority gate.
 */
export function assessRoadmapImpact(proposal, roadmap = [], { capacityPerDay = 1, now = Date.now() } = {}) {
  const indexed = roadmap.map((m, i) => ({ ...m, order: m.order ?? i }))
  const before = scheduleMilestones(indexed, capacityPerDay)

  const injected = { ...proposal, order: indexed.length }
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
      const deadlineDays = (Date.parse(item.deadline) - now) / 86400000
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

  const requiresGate = shifted.length > 0 || deadlineRisks.length > 0 || proposal.source === 'proactive_agent'
  return {
    proposalId: proposal.id,
    proposalEtaDays: after.get(proposal.id),
    shifted,
    deadlineRisks,
    requiresGate,
    gateOptions: requiresGate
      ? ['accept_reestimate', 'swap_priority', 'split_chunk', 'defer']
      : ['accept_reestimate']
  }
}

/**
 * Applies an explicit gate decision and causally propagates updated ETAs.
 */
export function applyIntakeDecision(proposal, roadmap = [], decision, { capacityPerDay = 1 } = {}) {
  if (!['accept_reestimate', 'swap_priority', 'split_chunk', 'defer'].includes(decision)) {
    throw new RangeError(`Invalid intake decision: ${decision}`)
  }
  if (decision === 'defer') {
    return {
      roadmap: roadmap.map((m) => ({ ...m })),
      event: { type: 'intake.deferred', proposalId: proposal.id, source: proposal.source }
    }
  }

  const effective = decision === 'swap_priority'
    ? { ...proposal, priority: 'P0' }
    : decision === 'split_chunk'
      ? { ...proposal, effort: 'S', effortDays: EFFORT_DAYS.S }
      : proposal

  const nextItems = [...roadmap.map((m, i) => ({ ...m, order: m.order ?? i })), { ...effective, order: roadmap.length }]
  const etas = scheduleMilestones(nextItems, capacityPerDay)
  const propagated = nextItems.map((m) => ({ ...m, etaDays: etas.get(m.id) }))

  return {
    roadmap: propagated,
    event: {
      type: 'intake.accepted',
      proposalId: proposal.id,
      decision,
      source: proposal.source,
      proposalEtaDays: etas.get(proposal.id)
    }
  }
}

/**
 * Decides whether TurnMesh should wake a proactive horizon/research agent
 * instead of sitting idle with an empty backlog and clean triage.
 */
export function shouldTriggerProactive(state = {}, options = {}) {
  const tasks = state.tasks || []
  const triageIssues = state.triageIssues ?? 0
  const ready = tasks.filter((t) => t.status === 'pronta').length
  const active = tasks.filter((t) => ['despachada', 'em_curso', 'revisao', 'integracao'].includes(t.status)).length
  const pendingGates = options.pendingIntakeGates ?? 0

  if (triageIssues > 0) return { trigger: false, reason: 'triage_active' }
  if (ready > 0 || active > 0) return { trigger: false, reason: 'work_in_progress' }
  if (pendingGates > 0) return { trigger: false, reason: 'awaiting_user_gate' }
  return { trigger: true, reason: 'idle_empty_backlog' }
}
