import { effortFits } from './budget.mjs'

/**
 * Skill-aware Pareto router: scores eligible harnesses for a task using empirical
 * approval rate, capacity headroom, homeHarness affinity, and budget chunkPolicy fit.
 */
export function scoreHarness(task, harness, { budget, stats = {}, used = 0, capacity = 1 } = {}) {
  if (!budget?.available) return -Infinity
  if (used >= capacity) return -Infinity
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

  return Number((successRate + headroom * 0.25 + homeBonus + budgetBonus - avgLatencyPenalty).toFixed(4))
}

export function selectHarness(task, harnesses, ctx) {
  let best = null
  for (const h of harnesses) {
    const score = scoreHarness(task, h, {
      budget: ctx.budgets[h],
      stats: ctx.stats,
      used: ctx.used[h] || 0,
      capacity: ctx.capacities[h] ?? 1
    })
    if (!Number.isFinite(score)) continue
    if (!best || score > best.score) best = { harness: h, score }
  }
  return best
}
