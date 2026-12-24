/**
 * First-class Staging Environments & Safe Production Synthetic Users (`STG-02`).
 * Validates `stagingEnv` bindings across local multi-project repos and enforces
 * non-polluting safety guardrails for `SYNTHETIC_QA` users.
 */

export const DATA_ACCESS_MODES = Object.freeze(['ephemeral-copy', 'synthetic-only'])

export function validateStagingEnv(env) {
  const errors = []
  if (!env || typeof env !== 'object') {
    return { ok: false, errors: ['stagingEnv must be an object'] }
  }
  for (const field of ['id', 'project', 'bootCmd']) {
    if (!env[field] || typeof env[field] !== 'string') {
      errors.push(`missing string ${field}`)
    }
  }
  if (!env.readyCheck || typeof env.readyCheck !== 'object' || (!env.readyCheck.url && !env.readyCheck.stdoutRegex)) {
    errors.push('readyCheck must define url or stdoutRegex')
  }
  if (!env.dataAccess || !DATA_ACCESS_MODES.includes(env.dataAccess.mode)) {
    errors.push(`dataAccess.mode must be one of: ${DATA_ACCESS_MODES.join(', ')}`)
  } else {
    if (env.dataAccess.allowExternalNet === true) {
      errors.push('dataAccess.allowExternalNet must be false for deterministic local staging')
    }
    if (env.dataAccess.redactPII !== true) {
      errors.push('dataAccess.redactPII must be true')
    }
  }
  return { ok: errors.length === 0, errors }
}

export function validateSyntheticUserPolicy(policy) {
  const errors = []
  if (!policy || typeof policy !== 'object') {
    return { ok: false, errors: ['policy must be an object'] }
  }
  if (policy.flag !== 'SYNTHETIC_QA') errors.push('flag must be SYNTHETIC_QA')
  if (!policy.header || policy.header !== 'X-TurnMesh-Synthetic') errors.push('header must be X-TurnMesh-Synthetic')
  if (!String(policy.tenantPrefix || '').startsWith('syn-')) errors.push('tenantPrefix must start with "syn-"')
  if (policy.analytics !== 'drop') errors.push('analytics must be "drop"')
  if (typeof policy.maxReqPerMin !== 'number' || !(policy.maxReqPerMin >= 1 && policy.maxReqPerMin <= 5)) {
    errors.push('maxReqPerMin must be between 1 and 5')
  }
  return { ok: errors.length === 0, errors }
}
