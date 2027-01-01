// Read an optional local display log. Never infer a bill or an actor from a reservation.
const text = v => typeof v === 'string' && v.trim().length > 0
const amount = v => Number.isFinite(v) && v >= 0 ? v : null
const scalar = v => text(v) || typeof v === 'boolean' || Number.isFinite(v)
const responders = new Set(['model', 'rule', 'agent', 'person'])

function display(e, native) {
  const row = {
    at: e.at, question: e.question, ok: native || (e.ok ?? scalar(e.answer)),
    answer: scalar(e.answer) ? e.answer : null,
    cost_usd: amount(native ? e.costUsd : e.cost_usd)
  }
  if (text(e.asked_by)) row.asked_by = e.asked_by
  if (text(e.project)) row.project = e.project
  if (responders.has(e.by)) row.by = e.by
  if (!native && typeof e.agrees === 'boolean') row.agrees = e.agrees
  const rule = native ? e.ruleAnswer : e.rule
  if (scalar(rule)) row.rule = rule
  const delay = amount(native ? e.latencyMs : e.latency_ms)
  if (delay !== null) row.latency_ms = delay
  // A low-confidence model prediction can be replaced by a fallback.
  if ((!native || e.by === 'model') && amount(e.confidence) !== null && e.confidence <= 1)
    row.confidence = e.confidence
  return row
}

function tally(rows, field) {
  const counts = new Map()
  for (const row of rows) {
    const key = row[field] ?? 'not recorded'
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return [...counts].sort((a, b) => b[1] - a[1])
}

export function summarizeDecisions(events, now) {
  const reserved = new Set(), answered = new Map(), conflicts = new Set()
  const ordered = []
  for (const e of events) {
    if (!text(e?.question) || !text(e.at) || !Number.isFinite(Date.parse(e.at))) continue
    if (e.type === undefined) {
      // Historical logs can record a failed question or a comparison without an answer.
      if (e.ok !== undefined && typeof e.ok !== 'boolean') continue
      if (e.ok === undefined && !scalar(e.answer) && typeof e.agrees !== 'boolean') continue
      ordered.push({ row: display(e, false) })
      continue
    }
    if (!text(e.id)) continue
    if (e.type === 'decision_reserved') {
      if (!answered.has(e.id)) reserved.add(e.id)
      continue
    }
    if (e.type !== 'decision_answered' || !scalar(e.answer)) continue
    reserved.delete(e.id)
    const row = display(e, true)
    // Replaying the same display record with a new event sequence is harmless.
    if (answered.has(e.id)) {
      if (answered.get(e.id) !== JSON.stringify(row)) conflicts.add(e.id)
      continue
    }
    answered.set(e.id, JSON.stringify(row))
    ordered.push({ id: e.id, row })
  }
  const rows = ordered.filter(x => !conflicts.has(x.id)).map(x => x.row)
  const start = new Date(now).setHours(0, 0, 0, 0)
  const end = new Date(start)
  end.setDate(end.getDate() + 1)
  const today = rows.filter(r => Date.parse(r.at) >= start && Date.parse(r.at) < end)
  const priced = today.filter(r => r.cost_usd !== null)
  const compared = rows.filter(r => typeof r.agrees === 'boolean')
  return {
    total: rows.length, today: today.length, pending: reserved.size, conflicts: conflicts.size,
    costToday: priced.length ? priced.reduce((sum, r) => sum + r.cost_usd, 0) : null,
    unpriced: today.length - priced.length,
    byAsker: tally(rows, 'asked_by'), byQuestion: tally(rows, 'question'),
    compared: compared.length, agreed: compared.filter(r => r.agrees).length,
    recent: rows.slice(-6).reverse()
  }
}
