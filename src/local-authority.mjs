import { randomUUID, createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual as same } from 'node:util'
import { writeJsonAtomic } from './atomic.mjs'
import { handoffCut, sessionEligible, statePaths, withStateLock } from './coordinator.mjs'
import { verifyAck } from './handoff.mjs'

const text = v => typeof v === 'string' && !!v.trim()
const uuid = v => text(v) && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v)
const valid = g => g?.grantVersion === 2 && !g.pendingRecovery && typeof g.deliveryPending === 'boolean' &&
  text(g.current) && text(g.sessionId) && uuid(g.token) && uuid(g.grantId) && g.token !== g.grantId
const parse = data => JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data))
const read = p => parse(readFileSync(p.availability))

// A sequence alone misses priority edits. Bind all decision inputs, including metadata.
function fingerprint(p) {
  const hash = createHash('sha256')
  for (const file of [p.log, p.snapshot, p.pointers, p.availability]) {
    let data
    try { data = readFileSync(file) } catch (e) {
      if (e.code !== 'ENOENT') throw e
      hash.update('missing:')
      continue
    }
    if (file === p.pointers) {
      const doc = parse(data)
      delete doc.updated_at
      data = Buffer.from(JSON.stringify(doc))
    }
    hash.update(data.length + ':').update(data)
  }
  return hash.digest('hex')
}

function grant(current, sessionId) {
  return { current, sessionId, deliveryPending: true, grantVersion: 2, grantId: randomUUID(), token: randomUUID() }
}

// Only a synchronous local rename can be reconciled by this locked readback.
function replace(p, doc, coordinator) {
  const next = { ...doc, coordinator }
  try {
    writeJsonAtomic(p.availability, next)
    return 'committed'
  } catch {
    try {
      const actual = read(p)
      if (same(actual, next)) return 'committed'
      if (same(actual, doc)) return 'refused'
    } catch { /* unreadable outcome */ }
    return 'uncertain'
  }
}

export async function resumeDelivery(dir, deliver, expectedId) {
  return activate(dir, deliver, g => expectedId === undefined || g.grantId === expectedId)
}

async function activate(dir, deliver, matches) {
  try {
    const p = statePaths(dir)
    const doc = withStateLock(dir, () => read(p))
    const g = doc.coordinator
    if (!valid(g) || !sessionEligible(doc, g.current, g.sessionId)) return 'refused'
    if (!matches(g)) return 'superseded'
    if (!g.deliveryPending) return 'delivered'
    const route = Object.freeze({ holder: g.current, sessionId: g.sessionId, grantId: g.grantId })
    let received = false
    try { received = await deliver(route, g.token) } catch { /* never propagate private port details */ }
    const active = { ...g, deliveryPending: false }
    return withStateLock(dir, () => {
      const now = read(p)
      if (same(now.coordinator, active)) return 'delivered'
      if (!same(now.coordinator, g)) return 'superseded'
      if (received !== true || !sessionEligible(now, g.current, g.sessionId)) return 'delivery_pending'
      const result = replace(p, now, active)
      if (result === 'refused') return 'delivery_pending'
      return result === 'committed' ? 'delivered' : 'uncertain'
    })
  } catch { return 'uncertain' }
}

/** Private host API. Only public facts and opaque operations escape a preparation. */
export function localAuthority(dir, options) {
  let token, sessionId, deliver, lockWaitMs
  try { ({ token, sessionId, deliver, lockWaitMs = 5000 } = options) }
  catch { throw new Error('private host required') }
  if (!text(token) || !text(sessionId) || typeof deliver !== 'function') throw new Error('private host required')
  if (!Number.isSafeInteger(lockWaitMs) || lockWaitMs < 0) throw new Error('invalid lock wait')
  const p = statePaths(dir)
  const locked = fn => withStateLock(dir, fn, { timeoutMs: lockWaitMs })
  function prepare({ id, from, to }) {
    let prior, state, pin
    try {
      locked(() => {
        const doc = read(p)
        prior = doc.coordinator
        if (!valid(prior) || prior.deliveryPending || prior.current !== from || prior.sessionId !== sessionId ||
            prior.token !== token || ![id, from, to].every(text) || from === to || !sessionEligible(doc, to))
          throw new Error('invalid offer')
        state = handoffCut(dir)
        pin = fingerprint(p)
      })
    } catch { throw new Error('preparation refused') }
    const facts = { ...state, handoffId: id, revision: randomUUID(), nextAction: 'resume_coordination' }
    let consumed = false, trial, installed, returned = false

    function moveLease(ack, recipient) {
      if (consumed) return 'refused'
      consumed = true
      if (!text(recipient) || recipient === sessionId) return 'refused'
      let attempted = false
      try {
        const accepted = structuredClone(ack)
        return locked(() => {
          const doc = read(p)
          if (!same(doc.coordinator, prior) || !sessionEligible(doc, to, recipient) ||
              !verifyAck(accepted, facts).ok || !same(handoffCut(dir), state) || fingerprint(p) !== pin) return 'refused'
          trial = grant(to, recipient)
          attempted = true
          const result = replace(p, doc, trial)
          if (result === 'committed') installed = trial
          return result
        })
      } catch { return attempted ? 'uncertain' : 'refused' }
    }

    function giveBack() {
      if (!trial || returned || installed !== trial) return 'refused'
      returned = true
      try {
        return locked(() => {
          const doc = read(p)
          if (!same(doc.coordinator, { ...trial, deliveryPending: false })) return 'superseded'
          if (!sessionEligible(doc, from, sessionId)) return 'refused'
          handoffCut(dir)
          const next = grant(from, sessionId)
          const result = replace(p, doc, next)
          if (result === 'committed') installed = next
          return result
        })
      } catch { return 'uncertain' }
    }

    function ownership() {
      if (!trial || installed !== trial) return 'superseded'
      try {
        const now = locked(() => read(p).coordinator)
        if (!valid(now)) return 'uncertain'
        return same(now, { ...trial, deliveryPending: false }) ? 'current' : 'superseded'
      } catch { return 'uncertain' }
    }
    return Object.freeze({
      offer: structuredClone(facts), moveLease, giveBack, ownership,
      grantId: () => installed?.grantId,
      retired: Object.freeze({ sessionId: prior.sessionId, grantId: prior.grantId }),
      deliver: () => installed ? activate(dir, deliver, g => same({ ...g, deliveryPending: true }, installed)) : 'refused'
    })
  }
  return Object.freeze({ prepare })
}
