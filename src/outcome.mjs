/**
 * Raw (before review) versus corrected (after review fixes) task outcomes
 * (`outcome.v1`, TM-129), to measure what review really catches.
 *
 * Outcome: { taskId, reviewer, independent, raw: { testsPassed, confirmedFindings },
 *            corrected: { testsPassed, openFindings, reReviewed }, at }
 * `independent` means the reviewer's vendor differs from the author's.
 * `testsPassed: null` means unknown; it is never read as a pass or a failure.
 */
export const MIN_OUTCOMES = 5

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/
// Milliseconds at most: finer times would compare as equal.
// Date.parse rolls 02-30 over to March, so the calendar day is checked separately.
const isIso = (v) => {
  if (typeof v !== 'string' || !ISO_RE.test(v) || !Number.isFinite(Date.parse(v))) return false
  const day = v.slice(0, 10)
  return new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) === day
}
const isText = (v) => typeof v === 'string' && v.trim() !== ''
const isCount = (v) => Number.isInteger(v) && v >= 0
const isBool = (v) => typeof v === 'boolean'
const round = (v) => Number(v.toFixed(1))

export function validateOutcome(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { ok: false, errors: ['outcome must be an object'] }
  const errors = []
  if (o.schema !== undefined && o.schema !== 'outcome.v1') errors.push('schema must be outcome.v1')
  if (!isText(o.taskId)) errors.push('taskId is required')
  if (!isText(o.reviewer)) errors.push('reviewer is required')
  if (!isBool(o.independent)) errors.push('independent must be a boolean')
  for (const key of ['raw', 'corrected']) {
    const passed = o[key]?.testsPassed
    if (passed !== null && !isBool(passed)) errors.push(`${key}.testsPassed must be a boolean or null`)
  }
  const confirmed = o.raw?.confirmedFindings
  const open = o.corrected?.openFindings
  if (!isCount(confirmed)) errors.push('raw.confirmedFindings must be a non-negative integer')
  if (!isCount(open)) errors.push('corrected.openFindings must be a non-negative integer')
  if (isCount(confirmed) && isCount(open) && open > confirmed) errors.push('corrected.openFindings cannot exceed raw.confirmedFindings')
  if (!isBool(o.corrected?.reReviewed)) errors.push('corrected.reReviewed must be a boolean')
  if (!isIso(o.at)) errors.push('at must be an ISO timestamp')
  return { ok: errors.length === 0, errors }
}

/**
 * Invalid outcomes are ignored and only the latest one per task counts.
 * `fixedPct` is a share of findings and `reReviewedPct` a share of tasks with
 * findings, so both stay null when review confirmed nothing.
 */
export function summarizeOutcomes(list) {
  const latest = new Map()
  for (const o of Array.isArray(list) ? list : []) {
    if (!validateOutcome(o).ok) continue
    const seen = latest.get(o.taskId)
    if (!seen || Date.parse(o.at) >= Date.parse(seen.at)) latest.set(o.taskId, o)
  }
  const tasks = [...latest.values()]
  const n = tasks.length
  if (n < MIN_OUTCOMES) {
    return { measured: false, sampleSize: n, tasksWithFindingsPct: null, findingsPerTask: null, fixedPct: null, reReviewedPct: null, independentPct: null }
  }
  const pct = (part, total) => total ? round((part / total) * 100) : null
  const sum = (pick) => tasks.reduce((acc, o) => acc + pick(o), 0)
  const withFindings = tasks.filter((o) => o.raw.confirmedFindings > 0)
  const found = sum((o) => o.raw.confirmedFindings)
  return {
    measured: true,
    sampleSize: n,
    tasksWithFindingsPct: pct(withFindings.length, n),
    findingsPerTask: round(found / n),
    fixedPct: pct(found - sum((o) => o.corrected.openFindings), found),
    reReviewedPct: pct(withFindings.filter((o) => o.corrected.reReviewed).length, withFindings.length),
    independentPct: pct(tasks.filter((o) => o.independent).length, n)
  }
}
