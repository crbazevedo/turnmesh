import { knownCount } from './events.mjs'

const FIVE_H_MS = 5 * 60 * 60 * 1000
const SEVEN_D_MS = 7 * 24 * 60 * 60 * 1000
const EFFORT_RANK = { S: 1, M: 2, L: 3 }

/**
 * A reset time in epoch milliseconds, or null when it cannot be read. `Date` reads a
 * text without a year, such as "Dec 25 15:00", as 2001, so a year must be there.
 * Numbers may be epoch seconds or milliseconds; anything before 2020 is not a reset time.
 */
export function readResetTime(until) {
  if (typeof until !== 'number' && !/\b20\d\d(?!\d)/.test(until)) return null
  const at = new Date(typeof until === 'number' && until < 1e11 ? until * 1000 : until).getTime()
  return at >= Date.UTC(2020) ? at : null
}

export function summarizeWindow(samples, now, windowMs) {
  const since = now - windowMs
  const rows = (samples || []).filter((m) => m.ts >= since && m.ts <= now)
  const acc = { messages: rows.length, tokens: 0, weightedTokens: 0, burnPerHour: 0 }
  if (!rows.length) return acc
  let earliest = now
  for (const r of rows) {
    acc.tokens += Number(r.total || r.tokens || 0)
    acc.weightedTokens += Number(r.weighted || r.total || r.tokens || 0)
    if (r.ts < earliest) earliest = r.ts
  }
  const spanHours = Math.max(0.25, (now - earliest) / 3600000)
  acc.burnPerHour = Math.round(acc.tokens / spanHours)
  return acc
}

export function empiricalCap(limits, harness) {
  const hits = (limits || [])
    .filter((e) => e.harness === harness && e.event === 'hit_limit' && Number(e.window5hTokens) > 0)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
  if (!hits.length) return null
  const recent = hits.slice(0, 5)
  const messages = recent.map((e) => knownCount(e.window5hMessages)).filter((n) => n !== null)
  return {
    tokens: Math.round(recent.reduce((s, e) => s + Number(e.window5hTokens), 0) / recent.length),
    messages: messages.length ? Math.round(messages.reduce((s, n) => s + n, 0) / messages.length) : null,
    samples: recent.length,
    lastAt: recent[0].at
  }
}

export function chooseChunkPolicy(available, estimatedPct) {
  if (!available) return 'none'
  if (estimatedPct == null) return 'M'
  if (estimatedPct >= 90) return 'none'
  if (estimatedPct >= 75) return 'S'
  if (estimatedPct >= 50) return 'M'
  return 'L'
}

export function effortFits(effort = 'M', chunkPolicy = 'M') {
  if (chunkPolicy === 'none') return false
  return (EFFORT_RANK[effort] ?? 2) <= (EFFORT_RANK[chunkPolicy] ?? 2)
}

/**
 * Default per-harness model tiers verified locally (see model-policy-audit.md).
 * Never fabricates credit balances: `freeCredits.measured` stays false unless verified.
 */
export const HARNESS_MODEL_TIERS = Object.freeze({
  claude: Object.freeze({
    S: { model: 'haiku-5-5', reasoningEffort: 'low' },
    M: { model: 'sonnet-5-6', reasoningEffort: 'medium' },
    L: { model: 'opus-5-6', reasoningEffort: 'high' },
    review: { model: 'opus-5-6', reasoningEffort: 'high' }
  }),
  antigravity: Object.freeze({
    S: { model: 'flash_lite', reasoningEffort: 'low' },
    M: { model: 'flash', reasoningEffort: 'medium' },
    L: { model: 'pro', reasoningEffort: 'high' },
    review: { model: 'pro', reasoningEffort: 'high' }
  }),
  grok: Object.freeze({
    S: { model: 'default', reasoningEffort: 'low' },
    M: { model: 'grok-4.7', reasoningEffort: 'medium' },
    L: { model: 'gpt-6.3-astra', reasoningEffort: 'high' },
    review: { model: 'gpt-6.3-astra', reasoningEffort: 'high' }
  }),
  codex: Object.freeze({
    S: { model: 'gpt-6.2-sol', reasoningEffort: 'low' },
    M: { model: 'gpt-6.2-astra', reasoningEffort: 'medium' },
    L: { model: 'gpt-6.3-astra', reasoningEffort: 'high' },
    review: { model: 'gpt-6.3-astra', reasoningEffort: 'high' }
  }),
  gemini: Object.freeze({
    S: { model: 'flash', reasoningEffort: 'low' },
    M: { model: 'flash', reasoningEffort: 'medium' },
    L: { model: 'pro', reasoningEffort: 'high' },
    review: { model: 'pro', reasoningEffort: 'high' }
  }),
  muse: Object.freeze({
    S: { model: 'muse-default', reasoningEffort: 'low' },
    M: { model: 'muse-default', reasoningEffort: 'medium' },
    L: { model: 'muse-default', reasoningEffort: 'medium' },
    review: { model: 'muse-default', reasoningEffort: 'medium' }
  })
})

/**
 * Selects model + reasoning effort for a task given harness quota pressure (`chunkPolicy`).
 * Free credits count only for the models they cover.
 * Caps effort downward under mid/high pressure and never selects `max` reasoning effort.
 */
export function resolveModelPolicy(task = {}, budget = {}) {
  const harness = budget.harness || task.harness || 'antigravity'
  const tiers = HARNESS_MODEL_TIERS[harness] || HARNESS_MODEL_TIERS.antigravity
  const chunkPolicy = budget.chunkPolicy || 'M'
  const effort = EFFORT_RANK[task.effort] ? task.effort : 'M'
  const isReview = task.kind === 'review'
  const baseKey = isReview ? 'review' : effort
  const base = tiers[baseKey] || tiers.M
  const covered = (model) => Boolean(budget.freeCredits?.active && budget.freeCredits.models?.includes(model))

  if (chunkPolicy === 'S') {
    const usePromo = covered(base.model) && (isReview || effort === 'L')
    const model = usePromo ? base.model : tiers.S.model
    return {
      harness,
      model,
      reasoningEffort: usePromo ? 'medium' : 'low',
      tier: usePromo ? 'promo_fallback' : 'S',
      usingFreeCredits: covered(model)
    }
  }
  if (chunkPolicy === 'M') {
    const downgraded = base.reasoningEffort === 'high' ? 'medium' : base.reasoningEffort
    const model = !isReview && effort === 'L' ? tiers.M.model : base.model
    return {
      harness,
      model,
      reasoningEffort: downgraded,
      tier: !isReview && effort === 'L' ? 'M' : baseKey,
      usingFreeCredits: covered(model)
    }
  }
  return {
    harness,
    model: base.model,
    reasoningEffort: base.reasoningEffort,
    tier: baseKey,
    usingFreeCredits: covered(base.model)
  }
}

export function evaluateHarnessBudget({
  harness,
  samples = null,
  limits = [],
  availability = null,
  freeCredits = null,
  now = Date.now()
}) {
  let available = true
  let etaToAvailableMin = 0
  const until = readResetTime(availability?.until)
  const resetAt = until === null ? null : new Date(until).toISOString()
  // Only a reset time that has passed makes it available again. One that is missing or unreadable does not.
  if (availability?.available === false && (until === null || until > now)) {
    available = false
    etaToAvailableMin = resetAt ? Math.ceil((until - now) / 60000) : null
  }

  const measured = Array.isArray(samples)
  if (!measured) {
    return {
      harness,
      measured: false,
      available,
      etaToAvailableMin,
      resetAt,
      window5h: { tokens: null, messages: null, estimatedCap: null, estimatedPct: null, timeToOutageMin: null },
      window7d: { tokens: null, messages: null },
      chunkPolicy: chooseChunkPolicy(available, null),
      freeCredits: freeCredits ? { active: Boolean(freeCredits.active), models: Array.isArray(freeCredits.models) ? freeCredits.models : [], measured: false, reserveForFallback: freeCredits.reserveForFallback !== false } : null
    }
  }

  const w5 = summarizeWindow(samples, now, FIVE_H_MS)
  const w7 = summarizeWindow(samples, now, SEVEN_D_MS)
  const cap = empiricalCap(limits, harness)
  const estimatedPct = !available
    ? 100
    : cap?.tokens
      ? Math.min(100, Math.round((w5.tokens / cap.tokens) * 100))
      : null
  const timeToOutageMin = !available
    ? 0
    : cap?.tokens && w5.burnPerHour > 0
      ? Math.max(0, Math.round(((cap.tokens - w5.tokens) / w5.burnPerHour) * 60))
      : null

  return {
    harness,
    measured: true,
    available,
    etaToAvailableMin,
    resetAt,
    window5h: { ...w5, estimatedCap: cap, estimatedPct, timeToOutageMin },
    window7d: w7,
    chunkPolicy: chooseChunkPolicy(available, estimatedPct),
    freeCredits: freeCredits ? { active: Boolean(freeCredits.active), models: Array.isArray(freeCredits.models) ? freeCredits.models : [], measured: false, reserveForFallback: freeCredits.reserveForFallback !== false } : null
  }
}
