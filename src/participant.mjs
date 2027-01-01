const identity = ['participant', 'provider', 'surface', 'instance', 'workspace',
  'account', 'session', 'actor', 'resource', 'role', 'operation', 'direction']
const privateKeys = ['grant', 'pool', 'plan', 'adapterVersion']
const label = value => typeof value === 'string' && value.trim() === value && value.length > 0

// The trusted local host supplies one binding and one observed operation.
// Retain just the planner-facing facts. No caller can get a key from this helper.
export function participantFacts(request, binding, evidence, now = Date.now()) {
  const hold = next => ({ roles: [], next, authorized: false })
  if (binding?.enabled === false) return hold('keep-disabled')
  if (!request || binding?.version !== 1 || binding.enabled !== true ||
      !identity.every(k => label(request[k]) && binding[k] === request[k])) return hold('refresh')
  if (request.surface === 'ui' || request.direction === 'manual') return hold('manual-brief')
  if (request.direction === 'proposal') return hold('review-proposal')
  if (request.direction !== 'invoke' || !['cli', 'api', 'assistant'].includes(request.surface) ||
      evidence?.version !== 1 || evidence.verified !== true || !label(evidence.source) ||
      ![...identity, ...privateKeys].every(k => label(binding[k]) && evidence[k] === binding[k]) ||
      ![now, evidence.observedAt, evidence.expiresAt].every(Number.isSafeInteger) ||
      evidence.observedAt < 0 || evidence.observedAt > now || now >= evidence.expiresAt) return hold('refresh')
  if (evidence.cost !== 'included') return hold('check-cost')
  return { participant: request.participant, operation: request.operation, roles: [request.role],
    expiresAt: evidence.expiresAt, next: 'consider', authorized: false }
}
