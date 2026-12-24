/**
 * TurnMesh Outer-Loop Topology & Preset Modes.
 *
 * Separates independent, parallel clocks with explicit sources and sinks:
 *  - job_shop:          resource-aware execution keeping max occupancy
 *  - proactive_horizon: expanding ambitions/roadmap via Intake proposals
 *  - bug_hunt:          looking for defects nobody has reported
 *  - planning_rituals:  milestones, releases, refinement, and retros
 *  - self_improve:      meta-evals, benchmarks, KB enrichment, skill tuning
 *  - reporting:         concise digests & urgent human notifications
 */

export const LOOP_DEFINITIONS = Object.freeze({
  job_shop: Object.freeze({
    id: 'job_shop',
    purpose: 'Resource-aware job-shop scheduling keeping max safe harness occupancy',
    sources: Object.freeze(['ready_tasks', 'retry_backoff', 'failed_ci', 'triage_findings']),
    sinks: Object.freeze(['events.jsonl', 'worktrees', 'pull_requests']),
    preferredHarnesses: Object.freeze(['antigravity', 'claude', 'grok'])
  }),
  proactive_horizon: Object.freeze({
    id: 'proactive_horizon',
    purpose: 'Proactive research to expand ambitions, north stars, and roadmap',
    sources: Object.freeze(['north_star', 'RETROS.md', 'kb/failure-modes.json', 'web_research']),
    sinks: Object.freeze(['intake_proposals', 'priority_gates']),
    preferredHarnesses: Object.freeze(['gemini', 'claude', 'antigravity'])
  }),
  bug_hunt: Object.freeze({
    id: 'bug_hunt',
    purpose: 'Looking for defects nobody has reported, reproduced before they are filed',
    sources: Object.freeze(['source_code', 'live_state', 'event_log', 'user_flows']),
    sinks: Object.freeze(['roadmap_stories', 'kb/failure-modes.json']),
    preferredHarnesses: Object.freeze(['claude', 'grok', 'antigravity'])
  }),
  planning_rituals: Object.freeze({
    id: 'planning_rituals',
    purpose: 'Milestone sequencing, release prep, backlog refinement, and retrospectives',
    sources: Object.freeze(['events.jsonl', 'merged_prs', 'RETROS.md', 'roadmap']),
    sinks: Object.freeze(['roadmap_etas', 'CHANGELOG.md', 'RETROS.md', 'BACKLOG.md']),
    preferredHarnesses: Object.freeze(['antigravity', 'claude'])
  }),
  self_improve: Object.freeze({
    id: 'self_improve',
    purpose: 'Meta-evals, benchmarks, failure-mode KB enrichment, and skill tuning',
    sources: Object.freeze(['eval_scorecard', 'bench_reports', 'review_findings']),
    sinks: Object.freeze(['kb/failure-modes.json', 'skills', 'pull_requests']),
    preferredHarnesses: Object.freeze(['claude', 'gemini', 'antigravity'])
  }),
  reporting: Object.freeze({
    id: 'reporting',
    purpose: 'Concise human digests, optional memory cards, and urgent user notifications',
    sources: Object.freeze(['pointers.json', 'events.jsonl', 'release_check']),
    sinks: Object.freeze(['cli_report', 'memory_cards', 'muse_notify']),
    preferredHarnesses: Object.freeze(['muse', 'antigravity'])
  })
})

export const PRESET_MODES = Object.freeze({
  max_throughput: Object.freeze({
    job_shop: Object.freeze({ enabled: true, intervalSec: 10 }),
    proactive_horizon: Object.freeze({ enabled: true, intervalSec: 900 }),
    bug_hunt: Object.freeze({ enabled: true, intervalSec: 3600 }),
    planning_rituals: Object.freeze({ enabled: true, intervalSec: 3600 }),
    self_improve: Object.freeze({ enabled: true, intervalSec: 14400 }),
    reporting: Object.freeze({ enabled: true, intervalSec: 1800 })
  }),
  balanced: Object.freeze({
    job_shop: Object.freeze({ enabled: true, intervalSec: 30 }),
    proactive_horizon: Object.freeze({ enabled: true, intervalSec: 1800 }),
    bug_hunt: Object.freeze({ enabled: true, intervalSec: 14400 }),
    planning_rituals: Object.freeze({ enabled: true, intervalSec: 7200 }),
    self_improve: Object.freeze({ enabled: true, intervalSec: 86400 }),
    reporting: Object.freeze({ enabled: true, intervalSec: 1800 })
  }),
  lean_conserve: Object.freeze({
    job_shop: Object.freeze({ enabled: true, intervalSec: 120 }),
    proactive_horizon: Object.freeze({ enabled: true, intervalSec: 7200 }),
    bug_hunt: Object.freeze({ enabled: true, intervalSec: 86400 }),
    planning_rituals: Object.freeze({ enabled: true, intervalSec: 86400 }),
    self_improve: Object.freeze({ enabled: true, intervalSec: 604800 }),
    reporting: Object.freeze({ enabled: true, intervalSec: 3600 })
  }),
  research_only: Object.freeze({
    job_shop: Object.freeze({ enabled: false, intervalSec: 0 }),
    proactive_horizon: Object.freeze({ enabled: true, intervalSec: 900 }),
    bug_hunt: Object.freeze({ enabled: true, intervalSec: 7200 }),
    planning_rituals: Object.freeze({ enabled: true, intervalSec: 7200 }),
    self_improve: Object.freeze({ enabled: true, intervalSec: 14400 }),
    reporting: Object.freeze({ enabled: true, intervalSec: 3600 })
  }),
  release_freeze: Object.freeze({
    job_shop: Object.freeze({ enabled: true, intervalSec: 30 }),
    proactive_horizon: Object.freeze({ enabled: false, intervalSec: 0 }),
    bug_hunt: Object.freeze({ enabled: true, intervalSec: 3600 }),
    planning_rituals: Object.freeze({ enabled: true, intervalSec: 1800 }),
    self_improve: Object.freeze({ enabled: false, intervalSec: 0 }),
    reporting: Object.freeze({ enabled: true, intervalSec: 900 })
  })
})

function parseTimeMs(val, fallback) {
  if (typeof val === 'number' && Number.isFinite(val)) return val
  if (typeof val === 'string') {
    const parsed = Date.parse(val)
    if (Number.isFinite(parsed)) return parsed
  }
  return fallback
}

/**
 * Resolves an effective outer-loop topology by layering user overrides on top
 * of a named preset mode (defaults to `balanced`). Throws on unknown modes so
 * a typo can never silently loosen a freeze preset.
 */
export function resolveOuterLoops(mode = 'balanced', overrides = {}) {
  const name = mode == null ? 'balanced' : mode
  if (!Object.hasOwn(PRESET_MODES, name)) {
    throw new RangeError(`Unknown outer-loop mode: ${name}`)
  }
  const base = PRESET_MODES[name]
  const safeOverrides = overrides && typeof overrides === 'object' ? overrides : {}
  const loops = {}
  for (const [id, def] of Object.entries(LOOP_DEFINITIONS)) {
    const presetCfg = base[id]
    const rawCustom = Object.hasOwn(safeOverrides, id) ? safeOverrides[id] : null
    const custom = rawCustom && typeof rawCustom === 'object' ? rawCustom : {}
    const enabled = typeof custom.enabled === 'boolean' ? custom.enabled : presetCfg.enabled
    let intervalSec = typeof custom.intervalSec === 'number' && Number.isFinite(custom.intervalSec) && custom.intervalSec >= 0
      ? custom.intervalSec
      : presetCfg.intervalSec
    if (enabled && intervalSec === 0) {
      intervalSec = PRESET_MODES.balanced[id].intervalSec
    }
    loops[id] = { ...def, enabled, intervalSec }
  }
  return { mode: name, loops }
}

/**
 * Evaluates all independent clocks in parallel and returns every loop
 * that is due to fire right now, along with the earliest next wakeup delay.
 */
export function evaluateOuterLoops({ mode = 'balanced', overrides = {}, lastRunAt = {}, now: rawNow = Date.now() } = {}) {
  const now = parseTimeMs(rawNow, Date.now())
  const safeLast = lastRunAt && typeof lastRunAt === 'object' ? lastRunAt : {}
  const { mode: resolvedMode, loops } = resolveOuterLoops(mode, overrides)

  const due = []
  let nextDelayMs = null

  for (const [id, cfg] of Object.entries(loops)) {
    if (!cfg.enabled || cfg.intervalSec <= 0) continue
    const intervalMs = cfg.intervalSec * 1000
    const lastMs = parseTimeMs(safeLast[id], 0)
    const elapsed = lastMs > now ? 0 : (now - lastMs)

    if (elapsed >= intervalMs) {
      due.push({
        id,
        overdueMs: Math.max(0, elapsed - intervalMs),
        sources: cfg.sources,
        sinks: cfg.sinks,
        preferredHarnesses: cfg.preferredHarnesses
      })
    } else {
      const remaining = intervalMs - elapsed
      if (nextDelayMs === null || remaining < nextDelayMs) nextDelayMs = remaining
    }
  }

  return {
    mode: resolvedMode,
    due,
    nextDelayMs: due.length > 0 ? 0 : nextDelayMs
  }
}

/**
 * Recommends an outer-loop preset mode based on live harness budgets/availability
 * and the current size/nature of the backlog.
 */
export function recommendPreset({ budgets = {}, backlog = {} } = {}) {
  const safeBacklog = backlog && typeof backlog === 'object' ? backlog : {}
  const entries = Object.values(budgets || {}).filter((b) => b && typeof b === 'object')
  const available = entries.filter((b) => b.available !== false && b.enabled !== false)
  const measuredPcts = available
    .map((b) => b.window5h?.estimatedPct)
    .filter((v) => typeof v === 'number' && Number.isFinite(v))
  const avgPct = measuredPcts.length ? measuredPcts.reduce((a, b) => a + b, 0) / measuredPcts.length : null
  const maxPct = measuredPcts.length ? Math.max(...measuredPcts) : null

  const total = Number(safeBacklog.total ?? 0)
  const ready = Number(safeBacklog.ready ?? 0)
  const urgent = Number(safeBacklog.urgentCount ?? 0)
  const releaseReady = Boolean(safeBacklog.releaseReady)
  const researchHeavy = Boolean(safeBacklog.researchHeavy)

  if (releaseReady || (urgent >= 2 && avgPct !== null && avgPct >= 65)) {
    return {
      preset: 'release_freeze',
      reasons: [releaseReady ? 'release_ready_gate' : `urgent=${urgent} with avgPct=${Math.round(avgPct)}%`],
      metrics: { availableHarnesses: available.length, avgPct, maxPct, total, ready }
    }
  }
  if (available.length <= 1 || (avgPct !== null && avgPct >= 75)) {
    return {
      preset: 'lean_conserve',
      reasons: [available.length <= 1 ? `only_${available.length}_available` : `avgPct=${Math.round(avgPct)}% >= 75%`],
      metrics: { availableHarnesses: available.length, avgPct, maxPct, total, ready }
    }
  }
  if (researchHeavy || (ready === 0 && total === 0)) {
    return {
      preset: 'research_only',
      reasons: [researchHeavy ? 'backlog_research_heavy' : 'empty_coding_backlog'],
      metrics: { availableHarnesses: available.length, avgPct, maxPct, total, ready }
    }
  }
  if (available.length >= 2 && ready >= 3 && (maxPct === null || maxPct < 50)) {
    return {
      preset: 'max_throughput',
      reasons: [`available=${available.length}`, `ready=${ready}`, maxPct == null ? 'headroom_unbounded' : `maxPct=${Math.round(maxPct)}% < 50%`],
      metrics: { availableHarnesses: available.length, avgPct, maxPct, total, ready }
    }
  }
  return {
    preset: 'balanced',
    reasons: ['healthy_mixed_workload'],
    metrics: { availableHarnesses: available.length, avgPct, maxPct, total, ready }
  }
}
