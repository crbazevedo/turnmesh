import { participantFacts } from './participant.mjs'

const label = value => typeof value === 'string' && value.trim() === value && value.length > 0
const time = value => Number.isSafeInteger(value) && value >= 0
const channels = {
  billing: { kinds: ['entitlement'], types: ['warning'] },
  access: { kinds: ['entitlement'], types: ['grace', 'cancellation', 'loss'] },
  permission: { kinds: ['grant'], types: ['revoked'] },
  quota: { kinds: ['entitlement', 'pool'], types: ['quota'] },
  service: { kinds: ['entitlement', 'pool'], types: ['outage'] }
}

function validEvent(event, now) {
  if (!event || event.verified !== true) return false
  const { workspace, provider, kind, key, account, channel, type, source, sequence,
    observedAt, expiresAt, endsAt, resetAt } = event
  if (![workspace, provider, kind, key, channel, type, source].every(label) ||
      !Object.hasOwn(channels, channel) || !channels[channel].kinds.includes(kind) ||
      (kind === 'pool' ? account !== null : !label(account)) ||
      ![sequence, observedAt, expiresAt].every(time) || observedAt > now || observedAt >= expiresAt)
    return false
  const update = channel !== 'billing' && ['unknown', 'restored'].includes(type)
  if (!update && !channels[channel].types.includes(type)) return false
  return (['grace', 'cancellation'].includes(type) ? time(endsAt) : endsAt === undefined) &&
    (resetAt === undefined || (type === 'quota' && time(resetAt)))
}

function stream({ workspace, provider, kind, key, account, channel }) {
  return JSON.stringify([workspace, provider, kind, key, account, channel])
}

function matches(event, binding) {
  const field = event.kind === 'entitlement' ? 'plan' : event.kind
  return event.workspace === binding.workspace && event.provider === binding.provider &&
    event.key === binding[field] && (event.kind === 'pool' || event.account === binding.account)
}

function signal(event, now) {
  const { kind, channel, type, observedAt, expiresAt, sequence, endsAt, resetAt } = event
  const state = now >= expiresAt ? 'unknown' : endsAt !== undefined && now >= endsAt ? 'loss' : type
  return { kind, channel, type, state, observedAt, expiresAt, sequence,
    endsAt: endsAt ?? null, resetAt: resetAt ?? null }
}

function validTerms(terms) {
  return label(terms?.scope) && label(terms.payee) && Number.isFinite(terms.budget) &&
    terms.budget >= 0 && typeof terms.publishes === 'boolean'
}

function validRow(row) {
  if (!row?.binding || !['task', 'schedule', 'delegation', 'review'].includes(row.kind)) return false
  const b = row.binding
  return [row.id, row.caseId, row.owner, row.checkpoint, b.participant, b.provider, b.workspace,
    b.account, b.plan, b.pool, b.grant, b.resource, b.operation, b.role, b.direction].every(label) &&
    (row.parent === null || label(row.parent)) && (row.receipt == null || label(row.receipt)) &&
    time(row.due) && time(row.nextCheck)
}

function replacement(row, events, now) {
  const { binding: current, terms, candidate } = row
  const b = candidate?.binding
  if (!b || candidate.available !== true || !validTerms(terms) || !validTerms(candidate.terms) ||
      b.participant === current.participant ||
      ((row.kind === 'review' || ['review', 'reviewer'].includes(current.role)) &&
        (!label(row.worker) || row.worker === b.participant))) return null
  const { workspace, resource, role, operation, direction } = current
  const request = { ...b, workspace, resource, role, operation, direction }
  const facts = participantFacts(request, b, candidate.evidence, now)
  if (facts.next !== 'consider') return null
  for (const event of events) {
    if (event.channel === 'billing' || !matches(event, b)) continue
    const { state } = signal(event, now)
    if (state !== 'restored' || candidate.evidence.observedAt < event.observedAt) return null
  }
  const changes = []
  if (current.provider !== b.provider || current.account !== b.account) changes.push('account')
  for (const k of ['scope', 'payee', 'budget']) if (terms[k] !== candidate.terms[k]) changes.push(k)
  if (terms.publishes || candidate.terms.publishes || operation === 'publish') changes.push('publication')
  return { participant: facts.participant, decision: 'required', changes }
}

function project(row, events, now) {
  const { id, caseId, parent, kind, owner, checkpoint, nextCheck, due, receipt, effect } = row
  const signals = events.filter(e => matches(e, row.binding)).map(e => signal(e, now))
  const item = { id, caseId, parent, kind, owner, checkpoint, nextCheck, due, receipt: receipt ?? null,
    signals, options: [], replacement: null }
  if (effect === 'confirmed' && label(receipt)) return { ...item, next: 'verify' }
  if (effect !== 'none' || receipt !== null) return { ...item, next: 'reconcile' }
  // An expired warning still orders later notices. It cannot block or restore access.
  const operational = signals.filter(s => s.channel !== 'billing')
  if (operational.every(s => s.state === 'restored')) {
    return { ...item, next: operational.length ? 'recheck' : 'keep' }
  }
  const alternative = replacement(row, events, now)
  return { ...item, next: 'compare', replacement: alternative,
    options: alternative ? ['wait', 'owner-brief', 'consider'] : ['wait', 'owner-brief'] }
}

// Host supplies one complete cut and one change. No cursor, owner or receipt is written here.
export function previewImpact({ now, previous, change, work } = {}) {
  const hold = status => ({ status, authorized: false, effects: [], items: [] })
  if (!time(now) || !Array.isArray(previous) || !Array.isArray(work) ||
      ![...work].every(validRow) || !validEvent(change, now)) return hold('invalid')
  if (change.expiresAt <= now) return hold('stale')
  const snapshots = new Map()
  for (const event of previous) {
    if (!validEvent(event, now) || snapshots.has(stream(event))) return hold('invalid')
    snapshots.set(stream(event), event)
  }
  const key = stream(change)
  const prior = snapshots.get(key)
  if (prior && (prior.sequence >= change.sequence || prior.observedAt > change.observedAt))
    return hold('out-of-order')
  snapshots.set(key, change)
  const events = [...snapshots.values()]
  const items = work.filter(row => matches(change, row.binding)).map(row => project(row, events, now))
  return { status: 'preview', authorized: false, effects: [], change: signal(change, now), items }
}
