import { effortFits, HARNESS_MODEL_TIERS, resolveModelPolicy } from './budget.mjs'

/**
 * Explicit capability matrix enforcing role separation across harnesses:
 * - Coding/CLI harnesses (antigravity, claude, grok, codex) may execute code & CLI tasks.
 * - gemini is restricted to non-code, non-CLI auxiliary tasks (research, eval, image, review).
 * - muse handles personal offload & direct user communication only (email, calendar, comms).
 */
export const DEFAULT_CAPABILITIES = Object.freeze({
  antigravity: Object.freeze(['code', 'cli', 'fix', 'sdlc', 'release', 'review', 'spec', 'impl', 'verify', 'docs', 'research', 'eval', 'retro', 'default']),
  claude: Object.freeze(['code', 'cli', 'fix', 'sdlc', 'review', 'spec', 'impl', 'verify', 'docs', 'research', 'eval', 'retro', 'default']),
  grok: Object.freeze(['code', 'cli', 'fix', 'review', 'spec', 'impl', 'verify', 'docs', 'default']),
  codex: Object.freeze(['code', 'cli', 'fix', 'review', 'spec', 'impl', 'verify', 'default']),
  gemini: Object.freeze(['research', 'eval', 'image', 'review', 'investigation', 'docs_review']),
  muse: Object.freeze(['email', 'calendar', 'comms', 'user_notify', 'personal_web', 'reports'])
})

/**
 * Skill-aware Pareto router: scores eligible harnesses for a task using explicit
 * capabilities, empirical approval rate, capacity headroom, homeHarness affinity,
 * and budget chunkPolicy fit.
 */
export function scoreHarness(task, harness, { budget, stats = {}, used = 0, capacity = 1, capabilities = null } = {}) {
  if (!budget?.available || budget.enabled === false) return -Infinity
  if (used >= capacity) return -Infinity
  const allowed = capabilities?.[harness] ?? DEFAULT_CAPABILITIES[harness]
  if (allowed && !allowed.includes(task.kind || 'default')) return -Infinity
  if (!effortFits(task.effort || 'M', budget.chunkPolicy)) return -Infinity

  const st = stats[`${harness}:${task.kind || 'default'}`]
  const total = st ? st.done + st.failed : 0
  // Laplace-smoothed success rate avoids cold-start bias (0.75 prior when unseen)
  const successRate = total > 0 ? (st.done + 3) / (total + 4) : 0.75
  const headroom = (capacity - used) / Math.max(1, capacity)
  const homeBonus = task.homeHarness === harness ? 0.15 : 0
  const budgetBonus = budget.window5h?.estimatedPct == null
    ? 0.05
    : Math.max(0, (100 - budget.window5h.estimatedPct) / 500)
  const avgLatencyPenalty = st && st.done > 0
    ? Math.min(0.2, (st.totalLatencyMs / st.done) / 300000)
    : 0
  // Reserve third-party promo credits (e.g., Grok GPT-6.3 Astra / Claude / Gemini) for L/review or outages
  const usable = Object.values(HARNESS_MODEL_TIERS[harness] ?? {}).some((tier) => budget.freeCredits?.models?.includes(tier.model))
  const promoPreservePenalty = budget.freeCredits?.active && usable &&
    budget.freeCredits.reserveForFallback !== false &&
    task.kind !== 'review' &&
    (task.effort || 'M') !== 'L'
    ? 0.12
    : 0

  return Number((successRate + headroom * 0.25 + homeBonus + budgetBonus - avgLatencyPenalty - promoPreservePenalty).toFixed(4))
}

export function selectHarness(task, harnesses, ctx) {
  let best = null
  for (const h of harnesses) {
    const score = scoreHarness(task, h, {
      budget: ctx.budgets[h],
      stats: ctx.stats,
      used: ctx.used[h] || 0,
      capacity: ctx.capacities[h] ?? 1,
      capabilities: ctx.capabilities
    })
    if (!Number.isFinite(score)) continue
    if (!best || score > best.score) {
      best = { harness: h, score, modelPolicy: resolveModelPolicy(task, { ...ctx.budgets[h], harness: h }) }
    }
  }
  return best
}

const PROJECT_PRIORITY_WEIGHT = { P0: 3, P1: 2, P2: 1, P3: 1 }

/**
 * Weighted proportional fair-share slot allocator across active projects.
 *
 * Guarantees simultaneous progress across projects (at least 1 slot per active
 * project whenever `totalSlots >= projects.length`), while awarding extra
 * capacity proportionally to project priority weight (`P1:2, P1:2, P2:1`, etc.).
 */
export function allocateProjectSlots(projects = [], totalSlots = 4) {
  const active = (Array.isArray(projects) ? projects : []).filter((p) => p?.id && p.active !== false)
  const slots = Math.max(0, Math.floor(Number(totalSlots) || 0))
  if (!active.length || slots === 0) return []

  const weighted = active.map((p) => ({
    id: p.id,
    priority: p.priority || 'P2',
    weight: Number.isFinite(p.weight) && p.weight > 0 ? p.weight : (PROJECT_PRIORITY_WEIGHT[p.priority] ?? 1),
    slots: 0,
    rem: 0
  }))

  let remaining = slots
  // Anti-starvation floor: 1 slot per active project if capacity allows
  if (slots >= weighted.length) {
    for (const w of weighted) {
      w.slots = 1
      remaining -= 1
    }
  }

  const totalWeight = weighted.reduce((sum, w) => sum + w.weight, 0)
  if (remaining > 0 && totalWeight > 0) {
    let assigned = 0
    for (const w of weighted) {
      const exact = (remaining * w.weight) / totalWeight
      const extra = Math.floor(exact)
      w.slots += extra
      w.rem = exact - extra
      assigned += extra
    }
    let leftover = remaining - assigned
    const ranked = [...weighted].sort((a, b) => b.rem - a.rem || b.weight - a.weight || a.id.localeCompare(b.id))
    let idx = 0
    while (leftover > 0) {
      ranked[idx % ranked.length].slots += 1
      idx += 1
      leftover -= 1
    }
  }

  return weighted.map(({ id, priority, weight, slots: allocated }) => ({ id, priority, weight, slots: allocated }))
}
