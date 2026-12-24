/**
 * Hybrid Deterministic + Agentic Outer-Loop FSM & Self-Reflection Auditor (`TM-087`).
 *
 * Replaces prompt-only discipline with explicit state machines per outer-loop.
 * Each state node is either:
 *  - `deterministic`: pure JS policy/check (immune to context compaction)
 *  - `agentic`: structured LLM/skill/tool invocation slot
 *  - `gate`: human-approval checkpoint (never blocks unrelated projects)
 *
 * Also implements the 6th outer-loop (`self_reflection`): audits recent ticks
 * and pointers for coordination bugs (passive heartbeats, silent edits,
 * single-harness monopoly, stale pointers, untracked CI failures) and emits
 * RCA-backed bug reports ready for intake into `roadmap.json` / GitHub Issues.
 */

import { createBugReport } from './intake.mjs'
import { ACTIVE, lastSign } from './triage.mjs'
import { DISCOVERY_DEFAULTS, DISCOVERY_LOOPS } from './discovery.mjs'
import { projectState } from './events.mjs'
import { AGENT_ARCHETYPES } from './archetypes.mjs'
import { buildExpertPrompt } from './expert.mjs'

export const NODE_KINDS = Object.freeze(['deterministic', 'agentic', 'gate'])
export const VALID_OUTCOMES = Object.freeze(['ok', 'fail', 'pending'])

export const OUTER_LOOP_FSMS = Object.freeze({
  job_shop: {
    id: 'job_shop',
    intervalSec: 10,
    initial: 'preflight',
    nodes: [
      { id: 'preflight', kind: 'deterministic', policy: 'checkPanelAndCi', maxVisits: 3, onOk: 'derive_state', onFail: 'recover_infra' },
      { id: 'recover_infra', kind: 'deterministic', policy: 'restartPanelOrFixCi', maxVisits: 2, onOk: 'preflight', onFail: 'escalate_rca' },
      { id: 'derive_state', kind: 'deterministic', policy: 'deriveDispatchState', onOk: 'plan_dispatch' },
      { id: 'plan_dispatch', kind: 'deterministic', policy: 'planMultiHarnessDispatch', onOk: 'mark_orbits' },
      { id: 'mark_orbits', kind: 'deterministic', policy: 'upsertPointersEmCurso', onOk: 'execute_wave' },
      { id: 'execute_wave', kind: 'agentic', skill: 'turnmesh', archetype: 'from_matchmaking', experts: [], harnessPolicy: 'from_dispatch_plan', onOk: 'verify_ci', onFail: 'escalate_rca' },
      { id: 'verify_ci', kind: 'deterministic', policy: 'ghPrChecksAndTests', onOk: 'merge_and_close', onFail: 'escalate_rca' },
      { id: 'merge_and_close', kind: 'deterministic', policy: 'guardedSquashMerge', onOk: 'done' },
      { id: 'escalate_rca', kind: 'agentic', skill: 'diagnostico-de-falhas', archetype: 'backend_engineer', experts: ['expert_observability', 'expert_distributed_systems'], harnessPolicy: 'independent_review', onOk: 'done' }
    ]
  },
  proactive_horizon: {
    id: 'proactive_horizon',
    intervalSec: 900,
    initial: 'check_idle',
    nodes: [
      { id: 'check_idle', kind: 'deterministic', policy: 'shouldTriggerProactive', onOk: 'research_horizon', onFail: 'done' },
      { id: 'research_horizon', kind: 'agentic', skill: 'turnmesh-decompose', archetype: 'product_manager', experts: ['product_designer', 'ux_researcher'], harnessPolicy: 'gemini_or_meta', onOk: 'intake_proposals' },
      { id: 'intake_proposals', kind: 'deterministic', policy: 'applyProposalToRoadmap', onOk: 'done' }
    ]
  },
  bug_hunt: {
    id: 'bug_hunt',
    intervalSec: 3600,
    initial: 'pick_area',
    nodes: [
      { id: 'pick_area', kind: 'deterministic', policy: 'nextDiscovery', onOk: 'hunt' },
      { id: 'hunt', kind: 'agentic', skill: 'turnmesh-proactive', archetype: 'backend_engineer', experts: ['expert_qa_playwright', 'expert_distributed_systems'], harnessPolicy: 'independent_review', onOk: 'reproduce' },
      { id: 'reproduce', kind: 'deterministic', policy: 'runFindingRepros', onOk: 'file_stories' },
      { id: 'file_stories', kind: 'deterministic', policy: 'recordDiscovery', onOk: 'done' }
    ]
  },
  planning_rituals: {
    id: 'planning_rituals',
    intervalSec: 3600,
    initial: 'check_due',
    nodes: [
      { id: 'check_due', kind: 'deterministic', policy: 'ritualsDue', onOk: 'run_ritual', onFail: 'done' },
      { id: 'run_ritual', kind: 'agentic', skill: 'engine-meta', archetype: 'product_owner', experts: ['expert_observability'], harnessPolicy: 'claude_or_antigravity', onOk: 'record_artifacts' },
      { id: 'record_artifacts', kind: 'deterministic', policy: 'validateRoadmapAndBacklog', onOk: 'done' }
    ]
  },
  self_improve: {
    id: 'self_improve',
    intervalSec: 14400,
    initial: 'collect_metrics',
    nodes: [
      { id: 'collect_metrics', kind: 'deterministic', policy: 'computeAnalyticsStats', onOk: 'propose_upgrade' },
      { id: 'propose_upgrade', kind: 'agentic', skill: 'engine-meta', archetype: 'ai_engineer', experts: ['expert_ddd_modeling'], harnessPolicy: 'independent_review', onOk: 'open_pr' },
      { id: 'open_pr', kind: 'deterministic', policy: 'branchPrCiGuard', onOk: 'done' }
    ]
  },
  reporting: {
    id: 'reporting',
    intervalSec: 1800,
    initial: 'snapshot',
    nodes: [
      { id: 'snapshot', kind: 'deterministic', policy: 'collectStatsAndHealth', onOk: 'notify_human' },
      { id: 'notify_human', kind: 'agentic', skill: 'turnmesh', archetype: 'product_manager', experts: [], harnessPolicy: 'muse_or_chat', onOk: 'done' }
    ]
  },
  self_reflection: {
    id: 'self_reflection',
    intervalSec: 300,
    initial: 'audit_loops',
    nodes: [
      { id: 'audit_loops', kind: 'deterministic', policy: 'auditOuterLoops', onOk: 'triage_findings' },
      { id: 'triage_findings', kind: 'deterministic', policy: 'prioritizeBugs', onOk: 'rca_and_file', onFail: 'done' },
      { id: 'rca_and_file', kind: 'agentic', skill: 'diagnostico-de-falhas', archetype: 'ai_engineer', experts: ['expert_observability', 'expert_distributed_systems'], harnessPolicy: 'independent_review', onOk: 'enqueue_fix' },
      { id: 'enqueue_fix', kind: 'deterministic', policy: 'createBugCardsAndCommit', onOk: 'done' }
    ]
  }
})

/**
 * Validates that every node in an outer-loop FSM has a legal kind and valid transitions.
 */
export function validateLoopFsm(fsm) {
  const errors = []
  if (!fsm || !fsm.id || !Array.isArray(fsm.nodes) || fsm.nodes.length === 0) {
    return { ok: false, errors: ['fsm must have id and non-empty nodes array'] }
  }
  const ids = new Set(fsm.nodes.map((n) => n.id))
  if (!ids.has(fsm.initial)) errors.push(`initial node "${fsm.initial}" not found`)
  for (const n of fsm.nodes) {
    if (!NODE_KINDS.includes(n.kind)) errors.push(`node "${n.id}" has invalid kind "${n.kind}"`)
    for (const edge of ['onOk', 'onFail']) {
      const target = n[edge]
      if (target && target !== 'done' && target !== 'failed' && !ids.has(target)) {
        errors.push(`node "${n.id}".${edge} points to unknown node "${target}"`)
      }
    }
  }
  return { ok: errors.length === 0, errors }
}

/**
 * Advances an outer-loop FSM by one step (fail-closed), returning the next
 * state node and an append-only transition trace record.
 * - Accepts only `ok | fail | pending` (throws on invalid outcome).
 * - `pending` holds on the current node (safe for human gates & async waits).
 *   Waiting is not a visit, however long it takes: only `ok` and `fail` count.
 * - Unhandled `fail` transitions to `'failed'` (never `'done'`).
 * - Enforces `node.maxVisits` (routes to `escalate_rca` if present, else `'failed'`).
 */
export function stepLoopFsm(fsm, { currentNode = fsm.initial, outcome = 'ok', visits = {}, now = new Date().toISOString() } = {}) {
  if (!VALID_OUTCOMES.includes(outcome)) {
    throw new Error(`Invalid FSM outcome "${outcome}". Expected one of: ${VALID_OUTCOMES.join(', ')}`)
  }
  const node = fsm.nodes.find((n) => n.id === currentNode)
  if (!node) throw new Error(`Unknown FSM node "${currentNode}" in loop "${fsm.id}"`)

  const nextVisits = { ...visits, [node.id]: (visits[node.id] || 0) + (outcome === 'pending' ? 0 : 1) }
  let nextId
  let reason = outcome
  if (outcome === 'pending') {
    nextId = node.id
  } else if (node.maxVisits && nextVisits[node.id] > node.maxVisits) {
    nextId = fsm.nodes.some((n) => n.id === 'escalate_rca') ? 'escalate_rca' : 'failed'
    reason = 'max_visits_exceeded'
  } else {
    nextId = outcome === 'fail' ? (node.onFail || 'failed') : (node.onOk || 'done')
  }

  return {
    loopId: fsm.id,
    from: node.id,
    kind: node.kind,
    outcome,
    reason,
    to: nextId,
    visits: nextVisits,
    at: now,
    traceEntry: {
      loopId: fsm.id,
      node: node.id,
      kind: node.kind,
      policy: node.policy || null,
      skill: node.skill || null,
      outcome,
      reason,
      next: nextId,
      visitCount: nextVisits[node.id],
      at: now
    }
  }
}

/**
 * Stretches longer than `breachMs` with no event and no task running, up to `now`.
 * A task counts as running for `staleMs` after its last sign of life; without that
 * limit, one forgotten task would hide every gap after it. State follows the order of
 * the log, even where the clock stepped back. An event without a readable time gets
 * the time of the one before it.
 */
function idleGaps(events, now, breachMs, staleMs) {
  const time = (e) => new Date(e.at ?? NaN).getTime()
  let at = events.map(time).find(Number.isFinite)
  if (at === undefined) return []
  const timed = events.map((event) => {
    at = Number.isFinite(time(event)) ? time(event) : at
    return { event: { ...event, at: new Date(at).toISOString() }, at }
  })
  const times = timed.map((e) => e.at).sort((a, b) => a - b)
  return times.map((from, i) => ({ from, to: Math.min(times[i + 1] ?? now, now) })).filter((g) => g.to - g.from > breachMs).map((g) => {
    const { tasks } = projectState(timed.slice(0, timed.findLastIndex((e) => e.at <= g.from) + 1).map((e) => e.event))
    const signs = tasks.filter((t) => ACTIVE.has(t.status)).map((t) => lastSign(t) + staleMs)
    return { from: Math.max(g.from, ...signs), to: g.to }
  }).filter((g) => g.to - g.from > breachMs)
}

/**
 * Self-Reflective Outer-Loop Auditor (`self_reflection`).
 * Inspects real tick/session telemetry and emits structured RCA-backed bug
 * findings covering the exact coordination failures seen in live runs.
 * `events` is a whole event log. With nothing to check, `ok` is false and `reason` says so.
 */
export function auditOuterLoops({
  recentTicks = [],
  edits = [],
  dispatches = [],
  eligibleHarnessCount = null,
  pointers = [],
  ciFailures = [],
  events = [],
  now = Date.now(),
  staleMs = 7_200_000,
  idleBreachMs = DISCOVERY_DEFAULTS.idleBreachMs
} = {}) {
  const findings = []

  // 1. Passive heartbeat drift (like BUG-001)
  const passiveStreak = recentTicks.filter((t) => t && t.ranLoopPolicy === false).length
  if (passiveStreak >= 2) {
    findings.push(createBugReport({
      id: 'SELF-HEARTBEAT-DRIFT',
      title: `Watchdog emitted ${passiveStreak} passive ticks without running loop-policy`,
      severity: 'S1',
      project: 'turnmesh',
      reproSteps: ['Inspect recentTicks where ranLoopPolicy === false'],
      expected: 'Every tick executes deterministic loop-policy FSM node',
      actual: `${passiveStreak} ticks skipped loop-policy`
    }))
  }

  // 2. Silent code edits without live em_curso Mesh orbit
  const silentEdits = edits.filter((e) => e && e.hasActivePointer === false)
  if (silentEdits.length > 0) {
    findings.push(createBugReport({
      id: 'SELF-SILENT-EDIT',
      title: `${silentEdits.length} code edit(s) occurred without an active em_curso orbit in pointers.json`,
      severity: 'S2',
      project: 'turnmesh',
      reproSteps: ['Compare edit events against pointers.json em_curso entries'],
      expected: 'Every code edit has a visible em_curso orbit before modifying files',
      actual: `${silentEdits.length} edits were invisible in the live Mesh`
    }))
  }

  // 3. Single-harness monopoly (>= 3 valid dispatches, and >= 2 eligible harnesses as counted by the caller, never assumed)
  const validDispatches = dispatches.map((d) => String(d?.harness || '').trim().toLowerCase()).filter(Boolean)
  if (Number.isInteger(eligibleHarnessCount) && eligibleHarnessCount >= 2 && validDispatches.length >= 3) {
    const distinct = new Set(validDispatches)
    if (distinct.size === 1) {
      findings.push(createBugReport({
        id: 'SELF-HARNESS-MONOPOLY',
        title: `All ${validDispatches.length} recent dispatches went to "${[...distinct][0]}" (${eligibleHarnessCount} harnesses eligible)`,
        severity: 'S2',
        project: 'turnmesh',
        reproSteps: ['Inspect dispatches[] harness distribution'],
        expected: 'Work spreads across enabled harnesses via dispatch-policy.mjs',
        actual: '100% routed to a single harness'
      }))
    }
  }

  // 4. Stale em_curso pointers
  const stale = pointers.filter((p) => {
    if (!p || p.status !== 'em_curso') return false
    const ts = lastSign(p)
    return Number.isFinite(ts) && now - ts > staleMs
  })
  if (stale.length > 0) {
    findings.push(createBugReport({
      id: 'SELF-STALE-POINTER',
      title: `${stale.length} em_curso pointer(s) stale past ${Math.round(staleMs / 60000)}m`,
      severity: 'S2',
      project: 'turnmesh',
      reproSteps: ['Check pointers.json items with status === "em_curso"'],
      expected: 'Active pointers update or close before stale threshold',
      actual: stale.map((s) => s.id).join(', ')
    }))
  }

  // 5. Untracked CI failures vs linked bugs missing recorded RCA
  const untrackedCi = ciFailures.filter((f) => f && !String(f.bugId || '').trim())
  if (untrackedCi.length > 0) {
    findings.push(createBugReport({
      id: 'SELF-UNTRACKED-CI',
      title: `${untrackedCi.length} CI failure(s) lack bug card linkage`,
      severity: 'S1',
      project: 'turnmesh',
      reproSteps: ['Inspect ciFailures[] with missing bugId'],
      expected: 'Every CI failure links a bug card',
      actual: `${untrackedCi.length} unlinked CI failures`
    }))
  }
  const incompleteRca = ciFailures.filter((f) => f && String(f.bugId || '').trim() && f.rcaRecorded === false)
  if (incompleteRca.length > 0) {
    findings.push(createBugReport({
      id: 'SELF-INCOMPLETE-RCA',
      title: `${incompleteRca.length} linked CI bug(s) missing recorded RCA evidence`,
      severity: 'S2',
      project: 'turnmesh',
      reproSteps: ['Inspect ciFailures[] with bugId set and rcaRecorded === false'],
      expected: 'Every linked CI bug records RCA root cause before closing',
      actual: incompleteRca.map((f) => f.bugId).join(', ')
    }))
  }

  // 6. Idle time and discovery loops that never ran, from the event log
  const gaps = idleGaps(events, now, idleBreachMs, staleMs)
  if (gaps.length > 0) {
    const minutes = (g) => Math.floor((g.to - g.from) / 60000)
    findings.push(createBugReport({
      id: 'SELF-IDLE-GAP',
      title: `${gaps.length} idle gap(s) longer than ${Math.round(idleBreachMs / 60000)}m, the longest ${Math.max(...gaps.map(minutes))}m`,
      severity: 'S2',
      project: 'turnmesh',
      reproSteps: ['Compare the times of consecutive events while no task is running'],
      expected: 'An idle loop runs discovery before the idle limit',
      actual: gaps.map((g) => `${minutes(g)}m from ${new Date(g.from).toISOString()} to ${new Date(g.to).toISOString()}`).join(', ')
    }))
  }
  const neverRan = events.length ? DISCOVERY_LOOPS.filter((id) => !events.some((e) => e.type === 'discovery_run' && e.loop === id)) : []
  if (neverRan.length > 0) {
    findings.push(createBugReport({
      id: 'SELF-DISCOVERY-NEVER-RAN',
      title: `${neverRan.length} discovery loop(s) have no recorded run`,
      severity: 'S2',
      project: 'turnmesh',
      reproSteps: ['Look for discovery_run events of each discovery loop'],
      expected: 'Every discovery loop has a discovery_run event',
      actual: neverRan.join(', ')
    }))
  }

  // Dispatches can only be judged when the eligible harnesses were counted.
  const judged = Number.isInteger(eligibleHarnessCount) ? dispatches : []
  const nothingChecked = [recentTicks, edits, judged, pointers, ciFailures, events].every((list) => list.length === 0)

  return {
    loopId: 'self_reflection',
    ok: !nothingChecked && findings.length === 0,
    ...(nothingChecked && { reason: 'nothing to check: no telemetry or events were given' }),
    findingCount: findings.length,
    findings
  }
}

/**
 * Canonical evidence sources inspected during semantic self-reflection RCA.
 */
export const SEMANTIC_REFLECTION_SOURCES = Object.freeze([
  'user_prompts',
  'specs_and_artifacts',
  'docs_and_skills',
  'session_transcripts',
  'outer_loop_events',
  'roadmap_and_pointers'
])

/**
 * Builds a grounded expert-agent prompt for semantic self-reflection RCA:
 * compares declared intent/contracts against observed outer-loop decisions
 * and events to surface semantic drift before silent bugs accumulate.
 */
export function buildSemanticReflectionPrompt({
  userPrompts = [],
  specsSummary = '',
  docsSummary = '',
  observedEvents = [],
  transcriptExcerpt = '',
  sources = SEMANTIC_REFLECTION_SOURCES
} = {}) {
  if (!Array.isArray(userPrompts) || userPrompts.length === 0) {
    throw new Error('buildSemanticReflectionPrompt requires non-empty userPrompts[]')
  }
  return [
    'You are a TurnMesh Semantic Self-Reflection RCA Expert.',
    `Evidence sources: ${sources.join(', ')}.`,
    'Compare DECLARED INTENT (user prompts, specs, docs) against OBSERVED EXECUTION (outer-loop events, transcripts).',
    'Output concise, actionable findings ONLY for real semantic inconsistencies (severity S1/S2, root cause, exact file/rule mismatch, minimal fix).',
    '',
    '=== DECLARED USER INTENT ===',
    userPrompts.map((p, i) => `${i + 1}. ${p}`).join('\n'),
    specsSummary ? `\n=== SPECS & ARTIFACTS ===\n${specsSummary}` : '',
    docsSummary ? `\n=== DOCS & SKILLS ===\n${docsSummary}` : '',
    observedEvents.length ? `\n=== OBSERVED OUTER-LOOP EVENTS ===\n${JSON.stringify(observedEvents, null, 2)}` : '',
    transcriptExcerpt ? `\n=== TRANSCRIPT EXCERPT ===\n${transcriptExcerpt}` : ''
  ].filter(Boolean).join('\n')
}

/**
 * Dual-run parity helper (`TM-094`): loads declarative `workflows/outer-loops.yaml`
 * via the zero-dep loader and falls back to compiled `OUTER_LOOP_FSMS` if the
 * loader function is unavailable or the file cannot be read.
 */
export function resolveOuterLoopFsms({ yamlPath = null, loadFn = null } = {}) {
  if (yamlPath && typeof loadFn === 'function') {
    try {
      const loaded = loadFn(yamlPath)
      if (loaded && Object.keys(loaded).length > 0) {
        return { source: 'yaml', fsms: loaded }
      }
    } catch {
      return { source: 'fallback', fsms: OUTER_LOOP_FSMS }
    }
  }
  return { source: 'compiled', fsms: OUTER_LOOP_FSMS }
}

/**
 * Resolves an agentic outer-loop FSM node's `archetype` and `experts` metadata
 * into a grounded `buildExpertPrompt()` dispatch envelope (`TM-118`).
 */
export function resolveNodeDispatchEnvelope(node, { project = 'turnmesh', question = null, contextPaths = [], principles = [] } = {}) {
  if (!node || node.kind !== 'agentic') {
    throw new Error('resolveNodeDispatchEnvelope requires an agentic FSM node')
  }
  const byId = new Map(AGENT_ARCHETYPES.map((a) => [a.id, a]))
  const primary = byId.get(node.archetype) || null
  const experts = (Array.isArray(node.experts) ? node.experts : []).map((id) => byId.get(id)).filter(Boolean)
  const roleLabel = primary ? primary.label : (node.archetype || 'Agentic Node')
  const expertLabels = experts.map((e) => e.label)
  const combinedRole = expertLabels.length ? `${roleLabel} (+ ${expertLabels.join(', ')})` : roleLabel
  const focusLines = [primary?.promptFocus, ...experts.map((e) => e.promptFocus)].filter(Boolean)
  const skills = [...new Set([node.skill, ...(primary?.skills || []), ...experts.flatMap((e) => e.skills || [])].filter(Boolean))]
  const tools = [...new Set([...(primary?.tools || []), ...experts.flatMap((e) => e.tools || [])].filter(Boolean))]
  const prompt = buildExpertPrompt({
    project,
    role: combinedRole,
    question: question || `Execute outer-loop node "${node.id}" using skill "${node.skill || 'turnmesh'}".`,
    contextPaths,
    principles: [...focusLines, ...principles]
  })
  return {
    nodeId: node.id,
    skill: node.skill || null,
    archetype: node.archetype || null,
    experts: experts.map((e) => e.id),
    harnessPolicy: node.harnessPolicy || null,
    skills,
    tools,
    prompt
  }
}
