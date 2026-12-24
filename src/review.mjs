/**
 * Evidence gate for independent reviews (TM-131).
 *
 * A finding may drive an automatic fix only when it can be checked: a
 * reproduction that was run and failed, or a violated done-criterion that
 * someone other than the reviewer confirmed. Everything else is logged,
 * because repairing false alarms can damage working code.
 */
const isText = (v) => typeof v === 'string' && v.trim() !== ''

export function buildReviewPrompt({ title, criteria = [], material }) {
  if (!isText(title) || !isText(material)) throw new Error('buildReviewPrompt requires title and material')
  return [
    `You are an independent reviewer of: ${title}`,
    'Do not edit files. Report only correctness defects. An empty list is a valid answer.',
    criteria.length ? `Done-criteria:\n${criteria.map((c) => `- ${c.id}: ${c.text}`).join('\n')}` : 'No done-criteria were declared.',
    'Return only JSON: {"findings":[{"id":"F1","claim":"...","repro":{"code":"..."},"criterionId":null}]}',
    'repro.code is a standalone Node ESM script, run from the repository root, that throws while the defect exists and exits 0 once it is fixed. Use criterionId when a declared criterion is violated.',
    `Material:\n${material}`
  ].join('\n\n')
}

/** End index of the object opening at `start`, ignoring braces inside strings; -1 when unclosed. */
function objectEnd(raw, start) {
  let depth = 0
  let inString = false
  for (let i = start; i < raw.length; i += 1) {
    const c = raw[i]
    if (inString) {
      if (c === '\\') i += 1
      else if (c === '"') inString = false
    } else if (c === '"') inString = true
    else if (c === '{') depth += 1
    else if (c === '}' && (depth -= 1) === 0) return i
  }
  return -1
}

/**
 * Reads the review object from a reply that may wrap it in prose or a fence.
 * Truncated, malformed or ambiguous replies throw: guessing which object is
 * the review could turn a real finding into an approval.
 */
export function parseReview(text) {
  const raw = String(text)
  const reviews = []
  for (let start = raw.indexOf('{'); start !== -1;) {
    const end = objectEnd(raw, start)
    if (end === -1) throw new Error('review reply is truncated: unclosed object')
    const segment = raw.slice(start, end + 1)
    if (segment.includes('"findings"')) reviews.push(segment)
    start = raw.indexOf('{', end + 1)
  }
  if (reviews.length > 1) throw new Error('review reply is ambiguous: more than one findings object')
  let doc = null
  try { doc = JSON.parse(reviews[0] ?? 'null') } catch { /* reported below */ }
  if (!Array.isArray(doc?.findings)) throw new Error('review reply has no findings array')
  return doc.findings
}

/**
 * `results` maps finding id to { ran, failed }, recorded by whoever ran the
 * reproduction or checked the criterion. The reviewer's own word that it fails is never enough.
 */
export function triageReview(findings, { criteria = [], results = {} } = {}) {
  const known = new Set(criteria.map((c) => c.id))
  const seen = new Set()
  const out = { fix: [], verify: [], log: [] }
  for (const f of findings) {
    if (!isText(f?.id) || !isText(f?.claim)) throw new Error('each finding needs id and claim')
    if (seen.has(f.id)) throw new Error(`duplicate finding id: ${f.id}`)
    seen.add(f.id)
    const result = Object.hasOwn(results, f.id) ? results[f.id] : null
    const checked = result?.ran === true && typeof result.failed === 'boolean'
    if (isText(f.repro?.code)) {
      if (!checked) out.verify.push({ ...f, reason: 'repro_not_run' })
      else if (result.failed === true) out.fix.push({ ...f, reason: 'repro_failed' })
      else out.log.push({ ...f, reason: 'repro_passed' })
    } else if (known.has(f.criterionId)) {
      if (!checked) out.verify.push({ ...f, reason: 'criterion_not_checked' })
      else if (result.failed === true) out.fix.push({ ...f, reason: 'criterion_violated' })
      else out.log.push({ ...f, reason: 'criterion_met' })
    } else out.log.push({ ...f, reason: 'no_evidence' })
  }
  return { ...out, verdict: out.fix.length ? 'changes' : out.verify.length ? 'pending' : 'approve' }
}
