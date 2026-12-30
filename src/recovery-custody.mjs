import { randomUUID, createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { isDeepStrictEqual as same } from 'node:util'
import { writeJsonAtomic } from './atomic.mjs'
import { handoffCut, sessionEligible, statePaths, withStateLock, LeaseError } from './coordinator.mjs'
import { CUSTODY_PREFIX, custodySeal, recoveryPending, verifyAck } from './handoff.mjs'

// Process-private capabilities. Losing the handle requires a fresh offer.
const handles = new WeakMap()
const text = s => typeof s === 'string' && !!s.trim()
const validOwner = o => Number.isSafeInteger(o?.pid) && o.pid > 0 && text(o.instance) &&
  (o.start == null || text(o.start))
function requireFact(ok) {
  if (ok instanceof Promise) ok.catch(() => {})
  if (ok !== true) throw new LeaseError('custody check refused')
}
function document(p) {
  const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(p.availability))
  const doc = JSON.parse(raw)
  requireFact(text(doc?.coordinator?.current) && text(doc.coordinator.token))
  return doc
}

// Bind non-grant availability facts and exact task files, including same-sequence edits.
function revision(p, { coordinator, ...availability }) {
  const hash = createHash('sha256').update(JSON.stringify(availability)).update('\0')
  for (const name of [p.log, p.snapshot, p.pointers]) {
    try {
      const data = readFileSync(name)
      hash.update(String(data.length) + ':').update(data)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      hash.update('missing:')
    }
  }
  return hash.digest('hex')
}

function replace(p, doc, fingerprint, coordinator) {
  requireFact(same(document(p), doc) && revision(p, doc) === fingerprint)
  writeJsonAtomic(p.availability, { ...doc, coordinator })
}

// This seal catches accidental drift, not a hostile filesystem writer.
const pinned = row => ({ ...row, custodySeal: custodySeal(row) })

export function stageCustody(dir, { expected, to, owner, manifest, authorize }) {
  return withStateLock(dir, () => {
    const p = statePaths(dir)
    const doc = document(p), old = doc.coordinator
    const identity = { pid: owner?.pid, instance: owner?.instance, start: owner?.start ?? null }
    requireFact(same(expected, old) && validOwner(identity) && text(to))
    requireFact(typeof manifest === 'string' && /^[a-f0-9]{64}$/.test(manifest))
    requireFact(sessionEligible(doc, to) && doc.harnesses?.[to]?.sessionId === undefined)
    const fingerprint = revision(p, doc)
    const cut = handoffCut(dir)
    let retired = []
    const pending = Object.hasOwn(old, 'pendingRecovery')
    // Only a plain publisher grant can enter custody for the first time.
    // Neither a damaged recovery record nor any session grant qualifies.
    if (recoveryPending(old) || !same(old, { current: old.current, token: old.token })) {
      const prior = pending ? old.pendingRecovery : old.recoveryOrigin
      requireFact(prior?.manifest === manifest && validOwner(prior.owner) && prior.owner.instance !== identity.instance)
      requireFact(Array.isArray(prior.retired) && !prior.retired.includes(identity.instance))
      retired = [...prior.retired, prior.owner.instance]
      const core = { current: old.current, token: old.token }
      if (pending) {
        requireFact(same(old, pinned({ ...core, pendingRecovery: prior })) && prior.version === 1 &&
          prior.fingerprint === fingerprint && text(prior.to) && text(prior.offer?.handoffId) &&
          same(prior.offer, { handoffId: prior.offer.handoffId, ...cut, nextAction: 'verificar-entregas' }))
      } else {
        requireFact(same(old, pinned({ ...core, recoveryOrigin: prior })) &&
          Number.isSafeInteger(prior.atSeq) && prior.atSeq >= 0 && prior.atSeq <= cut.lastSeq)
      }
    }
    const offer = { handoffId: randomUUID(), ...cut, nextAction: 'verificar-entregas' }
    const pendingRecovery = { version: 1, to, owner: identity, retired, manifest, fingerprint, offer }
    const fence = pinned({ current: 'custodia', token: CUSTODY_PREFIX + randomUUID(), pendingRecovery })
    const path = realpathSync(dir)
    requireFact(authorize?.(structuredClone(old), structuredClone(pendingRecovery)))
    replace(p, doc, fingerprint, fence)
    const handle = { offer: structuredClone(offer) }
    handles.set(handle, { path, fence })
    return handle
  })
}

export function activateCustody(dir, { handle, ack, validate }) {
  return withStateLock(dir, () => {
    const p = statePaths(dir)
    const doc = document(p)
    const entry = handles.get(handle)
    requireFact(entry?.path === realpathSync(dir) && same(entry.fence, doc.coordinator))
    const held = entry.fence.pendingRecovery
    requireFact(verifyAck(ack, held.offer).ok && held.fingerprint === revision(p, doc))
    requireFact(validate?.(structuredClone(held)))
    const next = pinned({ current: held.to, token: CUSTODY_PREFIX + randomUUID(),
      recoveryOrigin: { owner: held.owner, retired: held.retired, manifest: held.manifest, atSeq: held.offer.lastSeq } })
    replace(p, doc, held.fingerprint, next)
    handles.delete(handle)
    return next
  })
}
