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
