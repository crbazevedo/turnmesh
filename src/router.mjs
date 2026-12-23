import { effortFits, resolveModelPolicy } from './budget.mjs'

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
  const promoPreservePenalty = budget.freeCredits?.active &&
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
