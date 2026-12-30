import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const record = v => v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype
const exact = (v, keys) => record(v) && Reflect.ownKeys(v).length === keys.length &&
  keys.every(k => Object.hasOwn(v, k) && Object.hasOwn(Object.getOwnPropertyDescriptor(v, k), 'value'))
const text = s => typeof s === 'string' && s.trim().length > 0

/**
 * Observe a directory the trusted host already bound to the project.
 * Unlike coordinate status, never synthesize an empty lease on a failed read.
 * A file alone cannot prove its own origin, freshness or the absence of work.
 */
export function readPresence(dir) {
  try {
    if (!text(dir)) return 'unknown'
    const bytes = readFileSync(join(dir, 'last-availability.json'))
    const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    const data = JSON.parse(raw)
    if (!record(data) || !Object.hasOwn(data, 'coordinator')) return 'unknown'
    // Accept the atomic writer's format and compact JSON. Refuse duplicate
    // keys, including escaped aliases that could hide an earlier holder.
    if (raw.trim() !== JSON.stringify(data, null, 2) && raw.trim() !== JSON.stringify(data)) return 'unknown'
    const lease = data.coordinator
    if (record(lease) && Object.hasOwn(lease, 'current') && text(lease.current) &&
        Object.hasOwn(lease, 'token') && text(lease.token)) return 'present'
    if (lease !== null || !Object.keys(data).every(k => ['coordinator', 'harnesses'].includes(k))) return 'unknown'
    if (Object.hasOwn(data, 'harnesses') &&
        (!record(data.harnesses) || !Object.values(data.harnesses).every(record))) return 'unknown'
    return 'absent'
  } catch {
    return 'unknown'
  }
}

const fields = ['repo', 'story', 'pr', 'base', 'head']
const matches = (s, re) => typeof s === 'string' && re.test(s)
const sha = s => matches(s, /^[a-f0-9]{40}$/)
const valid = t => exact(t, fields) && matches(t.repo, /^[\w.-]+\/[\w.-]+$/) &&
  matches(t.story, /^[A-Z]+-[1-9]\d*$/) && Number.isSafeInteger(t.pr) && t.pr > 0 &&
  sha(t.base) && sha(t.head) && t.base !== t.head
const hold = reason => ({ ok: false, reason, operational: 'pending' })

/**
 * Run the reconcile_live step only. The trusted caller authenticates the
 * source and resolves current evidence synchronously outside the PR.
 * The one-use check ID prevents accidental replay, not a dishonest resolver.
 */
export function reconcileRemote(target, resolve) {
  try {
    if (!valid(target)) return hold('invalid_target')
    const request = Object.freeze({ ...target, check: randomUUID() })
    const result = resolve(request)
    const live = result?.presence === 'present'
    const keys = [...fields, 'check', 'source', 'presence', 'remote', 'local']
    if (live) keys.push('leaseVerified')
    if (!exact(result, keys) || !valid(target) ||
        fields.some(k => target[k] !== request[k] || result[k] !== request[k]) ||
        result.check !== request.check) return hold('invalid_evidence')
    if (result.remote !== 'clear') return hold('remote_unresolved')
    if (live) {
      if (result.source !== 'coordinator' || result.leaseVerified !== true ||
          result.local !== 'clear') return hold('live_reconciliation_required')
      return { ok: true, reason: 'reconciled', operational: 'verified' }
    }
    if (result.presence !== 'absent' || !['host', 'owner'].includes(result.source)) return hold('unknown_presence')
    if (!['clear', 'unknown'].includes(result.local)) return hold('local_conflict')
    return { ok: true, reason: 'confirmed_absent', operational: 'pending' }
  } catch {
    return hold('unavailable')
  }
}

// A direct call prints only the local observation. No CLI flag grants an exception.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const presence = process.argv.length === 3 ? readPresence(process.argv[2]) : 'unknown'
  console.log(presence)
  if (presence === 'unknown') process.exitCode = 1
}
