const FIVE_H_MS = 5 * 60 * 60 * 1000
const SEVEN_D_MS = 7 * 24 * 60 * 60 * 1000
const EFFORT_RANK = { S: 1, M: 2, L: 3 }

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
  return {
    tokens: Math.round(recent.reduce((s, e) => s + Number(e.window5hTokens), 0) / recent.length),
    messages: Math.round(recent.reduce((s, e) => s + Number(e.window5hMessages || 0), 0) / recent.length),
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

export function evaluateHarnessBudget({
  harness,
  samples = null,
  limits = [],
  availability = null,
  now = Date.now()
}) {
  let available = true
  let etaToAvailableMin = 0
  let resetAt = availability?.until || null
  if (availability?.available === false) {
    if (availability.until) {
      const leftMs = Date.parse(availability.until) - now
      if (Number.isFinite(leftMs) && leftMs > 0) {
        available = false
        etaToAvailableMin = Math.ceil(leftMs / 60000)
      }
    } else {
      available = false
    }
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
      chunkPolicy: chooseChunkPolicy(available, null)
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
    chunkPolicy: chooseChunkPolicy(available, estimatedPct)
  }
}
