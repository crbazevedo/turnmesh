// TMR-251. Data only. The trusted reader authenticates and normalizes both cuts.
import { OUTER_LOOP_FSMS } from './loop-fsm.mjs'

const loops = Object.keys(OUTER_LOOP_FSMS)
const stages = ['bootstrap', 'goals', 'changes', 'next', 'plan', 'verify']
const entry = ['project', 'core', 'target', 'policy', 'profile', 'actor', 'role']
const changes = ['cut', 'cursor', 'grant', 'task', 'attempt', 'candidate', 'operation']
const id = v => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(v) && !/^(unknown|null|undefined)$/i.test(v)
const checkAt = c => Math.min(c.due, c.nextCheck ?? c.due)
const count = n => Number.isSafeInteger(n) && n >= 0
const match = (a, b, keys) => keys.every(k => id(a?.[k]) && a[k] === b?.[k])
const fresh = (at, now) => count(at) && count(now) && at <= now && now - at <= 60000

// A checkpoint saves reading, never permission. Always evaluate the new facts.
function restart({ history, bound }, limit) {
  const seen = new Set(), keys = [...entry]
  let previous = null
  for (const [i, stage] of stages.entries()) {
    const r = Array.isArray(history) && history[i]
    if (i === 1) keys.push('goal')
    if (i === 2) keys.push(...changes)
    if (i >= limit || r?.stage !== stage || !id(r.id) || seen.has(r.id) ||
        previous !== r.previous || !match(bound, r.bound, keys)) return stage
    seen.add(r.id)
    previous = r.id
  }
  return 'recheck'
}

function coverage(host, valid) {
  const { enabled, loops: rows } = host
  if (!Array.isArray(rows) || rows.length !== loops.length || !Array.isArray(enabled) ||
      new Set(enabled).size !== enabled.length || !enabled.every(k => loops.includes(k))) return 'coverage'
  for (const k of loops) {
    const r = rows.find(row => row?.type === k)
    const unknown = k + ':unknown'
    if (!valid(r, k) || r.at < host.cycle.at || r.at > host.observer.at) return unknown
    if (r.state === 'off' && !enabled.includes(k) && r.eligible === false && r.result === 'wait' && id(r.reason)) continue
    if (['no_record', 'late', 'overdue', 'offline', 'off', 'failed'].includes(r.state)) return k + ':' + r.state
    if (!enabled.includes(k) || !id(r.trigger)) return unknown
    if (r.state === 'holding' && r.eligible === false && r.result === 'wait' && id(r.reason)) continue
    if (r.state !== 'on_time' || r.eligible !== true || r.result !== 'verified') return unknown
  }
  return null
}

function wakeGap({ host: h, bound, now, readAt, expires, cases }) {
  if (h?.durable !== true || !count(h.providers) || !h.providers || h.missed !== 0) return 'recovery'
  const { tick, cycle, observer } = h
  const refs = new Set()
  const valid = (r, type) => {
    if (r?.type !== type || !match(bound, r, ['project', 'grant', 'operation', 'cut']) ||
        !fresh(r.at, now) || r.at > readAt || !id(r.source) || r.source === bound.actor ||
        !id(r.ref) || refs.has(r.ref)) return false
    refs.add(r.ref)
    return true
  }
  for (const k of ['schedule', 'watcher']) {
    if (!valid(h[k], k) || h[k].state !== 'observed' || h[k].instances !== 1 || h[k].at > tick?.at) return k
  }
  if (!valid(tick, 'tick') || tick.external !== true || tick.count !== 1) return 'tick'
  if (!valid(cycle, 'cycle') || cycle.at < tick.at || cycle.count !== 1 || cycle.overlaps !== 0 ||
      !count(cycle.inputs) || !cycle.inputs ||
      !(cycle.result === 'verified' || (cycle.result === 'wait' && id(cycle.reason)))) return 'cycle'
  if (!valid(observer, 'observer') || observer.at < cycle.at || observer.survives !== true ||
      !id(observer.consumer) || observer.consumer === bound.actor ||
      !count(observer.next) || observer.next <= now || observer.next >= expires ||
      cases.some(c => observer.next > checkAt(c))) return 'observer'
  return coverage(h, valid)
}

function capacity(pool, now, readAt) {
  return fresh(pool?.at, now) && pool.at <= readAt &&
    [pool.remaining, pool.cost, pool.review, pool.recovery].every(count) &&
    pool.remaining >= pool.cost + pool.review + pool.recovery
}

// Inspect one commitment and all its outstanding checks. No input grants a start.
export function bootstrap(f) {
  const { bound: b, current, tools, now, readAt, work: w, access } = f ?? {}
  const result = { role: 'observer', allowedNow: 'inspect', reason: null, effects: [],
    cases: [], missed: [], refs: [], wake: 'unknown', gap: null, next: null }
  function hold(reason, limit = 0) {
    return { ...result, reason, restart: limit ? restart(f, limit) : stages[0] }
  }
  if (f?.trusted !== true || !['inspect', 'repository', 'managed'].includes(access) ||
      !match(b, current, ['project', 'policy', 'actor', 'role', 'goal']) ||
      ![b.core, b.target].every(x => id(x) && /^[a-f0-9]{40}$/.test(x))) {
    result.allowedNow = 'wait'
    return hold('binding')
  }
  result.refs = [b.project, b.core, b.target, b.policy, b.goal]
  if (id(b.cut)) result.refs.push(b.cut)
  // Keep known checks visible on a hold. Never echo arbitrary input fields.
  const safe = v => id(v) ? v : null
  const cases = Array.isArray(f.cases) ? f.cases : []
  result.cases = Array.from(cases, c => ({
    id: safe(c?.id), owner: safe(c?.owner), due: count(c?.due) ? c.due : null,
    ...(c && Object.hasOwn(c, 'nextCheck') && { nextCheck: count(c.nextCheck) ? c.nextCheck : null }),
    fallback: safe(c?.fallback), effect: ['none', 'uncertain', 'verified'].includes(c?.effect) ? c.effect : null
  }))
  const chain = result.cases
  result.missed = chain.filter(c => c.due !== null && count(now) && checkAt(c) <= now).map(c => c.id)
  if (!match(b, current, entry)) return { ...hold('binding'), allowedNow: 'wait' }
  if (access !== 'managed') {
    if (['merged', 'partial'].includes(w?.delivery) || chain.some(c => c.effect === 'uncertain')) return hold('reconcile')
    return hold('local-evidence')
  }
  if (f.clean !== true || f.compatible !== true) return hold('checkout')
  if (tools?.git !== true || !count(tools.node) || tools.node < 20 || tools.network !== true) return hold('tools')
  if (tools.enabled !== true || tools.account !== true) return hold('access')
  if (f.isolated !== true) return hold('isolation')
  if ((f.exit !== undefined && f.exit !== 0) || !fresh(readAt, now) || !match(b, current, changes)) return hold('revalidate', 2)
  if (f.store !== b.project || !count(f.expires) || f.expires <= now) return hold('grant', 2)
  if (f.events !== 'contiguous' || f.projection !== 'matched' || f.pages !== 'complete') return hold('rebuild', 2)
  if (chain[0]?.id !== b.task || chain[0].owner !== b.actor || new Set(chain.map(c => c.id)).size !== chain.length ||
      chain.some(c => !c.id || !c.owner || c.due === null || c.nextCheck === null || !c.fallback)) return hold('ownership', 2)
  if (w?.delivery !== 'open' || chain.some(c => c.effect !== 'none')) return hold('reconcile', 2)
  if (result.missed.length) return hold('missed', 2)
  if (!['worker', 'reviewer', 'coordinator'].includes(b.role) ||
      !match(b, w, ['project', 'grant', 'cut', 'task', 'attempt', 'actor', 'candidate', 'role']) ||
      !id(w.scope) || !id(w.channel) ||
      w.reserved !== b.attempt || w.status !== 'active' || w.overlaps !== 0 ||
      (b.role === 'reviewer' && (!id(w.author) || w.author === b.actor))) return hold('assignment', 2)
  if (w.unmet !== 0 || w.p0Conflicts !== 0) return hold('priority', 3)
  if (!capacity(f.pool, now, readAt)) return hold('capacity', 3)

  result.role = b.role
  result.refs.push(b.task, b.attempt, b.candidate)
  result.allowedNow = { worker: 'resume', reviewer: 'review', coordinator: 'check' }[b.role]
  if (b.role === 'coordinator') {
    result.gap = wakeGap(f)
    result.wake = result.gap ? 'assisted' : 'verified'
    if (!result.gap) {
      result.next = f.host.observer.next
      result.refs.push(f.host.tick.ref, f.host.cycle.ref, f.host.observer.ref)
    }
  }
  return { ...result, restart: restart(f, result.gap ? 5 : stages.length) }
}
