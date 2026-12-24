/**
 * Playwright-first UI QA scenario schema & failure dedupe helpers (`QA-02b`).
 * Keeps TurnMesh core zero-dependency: validates declarative `qa-scenario.v1`
 * specs and computes deterministic failure digests before filing bugs/issues.
 */

import { createHash } from 'node:crypto'

export const QA_ACTIONS = Object.freeze([
  'goto',
  'click',
  'type',
  'assertVisible',
  'assertText',
  'waitIdle'
])

export function validateQaScenario(scenario) {
  const errors = []
  if (!scenario || typeof scenario !== 'object') {
    return { ok: false, errors: ['scenario must be an object'] }
  }
  if (!scenario.id || typeof scenario.id !== 'string') errors.push('missing string id')
  if (!scenario.envRef || typeof scenario.envRef !== 'string') errors.push('missing string envRef')
  if (!Array.isArray(scenario.steps) || scenario.steps.length === 0) {
    errors.push('steps must be a non-empty array')
  } else {
    scenario.steps.forEach((step, idx) => {
      if (!step || !QA_ACTIONS.includes(step.action)) {
        errors.push(`step[${idx}]: invalid action "${step?.action}"`)
      }
      if (!step?.target || typeof step.target !== 'string') {
        errors.push(`step[${idx}]: missing string target`)
      }
    })
  }
  if (scenario.acceptance && typeof scenario.acceptance === 'object') {
    for (const k of ['maxConsoleErrors', 'maxFailedRequests', 'maxActionMs']) {
      if (scenario.acceptance[k] !== undefined && (typeof scenario.acceptance[k] !== 'number' || scenario.acceptance[k] < 0)) {
        errors.push(`acceptance.${k} must be a non-negative number`)
      }
    }
  }
  return { ok: errors.length === 0, errors }
}

export function computeFailureDigest({ scenarioId, stepIndex, error }) {
  const normalized = `${String(scenarioId || '')}::${Number(stepIndex ?? -1)}::${String(error || '').trim().toLowerCase().slice(0, 240)}`
  return createHash('sha256').update(normalized).digest('hex').slice(0, 16)
}

/**
 * Zero-dependency Playwright-first QA runner (`TM-103`, Claude spec).
 * Races each step against `min(stepTimeoutMs, remainingTotal)`, normalizes
 * volatile tokens (timestamps/ports/UUIDs) before digesting, deduplicates
 * repeated failures via `knownDigests`, and always calls `driver.close()`.
 */
export async function runQaScenario(
  scenario,
  { driver, emitBug = null, knownDigests = new Set(), stepTimeoutMs = 10_000, totalTimeoutMs = 120_000 } = {}
) {
  const startMs = Date.now()
  const v = validateQaScenario(scenario)
  if (!v.ok) {
    return { ok: false, scenarioId: scenario?.id || null, failedStep: -1, error: v.errors.join('; '), digest: null, deduped: false, durationMs: Date.now() - startMs, exitCode: 2 }
  }
  if (!driver || typeof driver.run !== 'function') {
    return { ok: false, scenarioId: scenario.id, failedStep: -1, error: 'missing QA driver', digest: null, deduped: false, durationMs: Date.now() - startMs, exitCode: 2 }
  }

  const normalizeErr = (msg) => String(msg || '')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>')
    .replace(/\b\d{4}-\d{2}-\d{2}T[\d:.]+Z\b/g, '<ts>')
    .replace(/:\d{2,5}\b/g, ':<port>')

  const raceTimeout = (promise, ms) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout after ${ms}ms`)), Math.max(1, ms))
    promise.then(
      (res) => { clearTimeout(timer); resolve(res) },
      (err) => { clearTimeout(timer); reject(err) }
    )
  })

  try {
    for (let i = 0; i < scenario.steps.length; i++) {
      const elapsed = Date.now() - startMs
      const remaining = totalTimeoutMs - elapsed
      if (remaining <= 0) throw Object.assign(new Error('total scenario timeout'), { stepIndex: i })
      try {
        await raceTimeout(Promise.resolve(driver.run(scenario.steps[i])), Math.min(stepTimeoutMs, remaining))
      } catch (err) {
        const cleanErr = normalizeErr(err?.message || err)
        const digest = computeFailureDigest({ scenarioId: scenario.id, stepIndex: i, error: cleanErr })
        const deduped = knownDigests.has(digest)
        if (!deduped && typeof emitBug === 'function') {
          await emitBug({ digest, scenarioId: scenario.id, stepIndex: i, error: cleanErr })
          knownDigests.add(digest)
        }
        return { ok: false, scenarioId: scenario.id, failedStep: i, error: cleanErr, digest, deduped, durationMs: Date.now() - startMs, exitCode: 1 }
      }
    }
    return { ok: true, scenarioId: scenario.id, failedStep: null, error: null, digest: null, deduped: false, durationMs: Date.now() - startMs, exitCode: 0 }
  } finally {
    if (typeof driver.close === 'function') {
      try { await raceTimeout(Promise.resolve(driver.close()), 2000) } catch { /* bounded close */ }
    }
  }
}

/**
 * Summarizes QA run results into pass/fail counts, pass rate, and
 * deduplicated failure digests (`TM-116`).
 */
export function summarizeQaResults(results = []) {
  const list = Array.isArray(results) ? results : []
  const total = list.length
  const passed = list.filter((r) => r && r.ok === true).length
  const failed = list.filter((r) => r && r.ok === false)
  const digestCounts = new Map()
  for (const r of failed) {
    const key = r.digest || computeFailureDigest({ scenarioId: r.scenarioId, stepIndex: r.failedStep, error: r.error })
    const prev = digestCounts.get(key) || { digest: key, scenarioId: r.scenarioId || null, count: 0, sampleError: r.error || '' }
    prev.count += 1
    digestCounts.set(key, prev)
  }
  return {
    total,
    passed,
    failed: failed.length,
    passRate: total === 0 ? null : Math.round((passed / total) * 1000) / 1000,
    uniqueDigests: digestCounts.size,
    digests: [...digestCounts.values()].sort((a, b) => b.count - a.count)
  }
}
