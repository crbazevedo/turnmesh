import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { basename, join, resolve as absolute } from 'node:path'
import { createJsonExclusive, ensureParent, writeJsonAtomic } from './atomic.mjs'
import { readResetTime } from './budget.mjs'
import { appendEvent, inspectEventLog, projectState, readEvents } from './events.mjs'
import { assertLease, CUSTODY_PREFIX, rankSuccessors, recoveryPending } from './handoff.mjs'

/**
 * Live coordination state shared by every harness (TM-135).
 *
 * `events.jsonl` is the log, `snapshot.json` its projection, `pointers.json` the
 * task list and `last-availability.json` holds the lease. Each change checks the
 * lease and writes under one lock, so a session that lost coordination cannot
 * slip a change in, and concurrent writers cannot reuse an event number.
 */
export class LeaseError extends Error {}

export function statePaths(dir) {
  return {
    log: join(dir, 'events.jsonl'),
    snapshot: join(dir, 'snapshot.json'),
    pointers: join(dir, 'pointers.json'),
    availability: join(dir, 'last-availability.json'),
    lock: join(dir, 'state.lock')
  }
}

const activeLocks = new Set()
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/**
 * When a process started, as text that stays the same for its whole life, or
 * null if unknown. A pid can be given to a new process; pid plus start cannot.
 */
export function processStart(pid) {
  if (process.platform === 'linux') {
    // Field 22, in clock ticks since boot. The name in field 2 may contain spaces or ")".
    try { const stat = readFileSync(`/proc/${pid}/stat`, 'utf8'); return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] || null } catch { return null }
  }
  const r = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 2000, env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } })
  return (r.status === 0 && r.stdout.trim()) || null
}

let self = null
const owner = () => (self ??= { pid: process.pid, start: processStart(process.pid) })

/**
 * 0 means released. A dead owner counts as released, and so does one whose pid
 * now belongs to a process with another start. If either start is unknown, the
 * lock stays taken. Unknown content was never a valid lock.
 */
const isFree = (file, confirmed) => {
  const text = readFileSync(file, 'utf8')
  let held
  try { held = JSON.parse(text) } catch { return true }
  const { pid, start = null } = typeof held === 'number' ? { pid: held } : held ?? {}
  if (!Number.isInteger(pid) || pid <= 0) return true
  try { process.kill(pid, 0) } catch (err) { if (err.code === 'ESRCH') return true }
  if (!start || confirmed.has(text)) return false
  const now = processStart(pid)
  if (now && now !== start) return true
  if (now) confirmed.add(text) // looked up once per wait, not on every retry
  return false
}

/**
 * Runs a synchronous `fn` while holding the state lock. Not re-entrant.
 *
 * Locks are numbered files and only the highest number counts. Taking the lock
 * means creating the next number, which one process can do, once the current
 * one is free. Holders delete only lower numbers, so nobody can ever remove a
 * lock that is in use, even while recovering from a crash.
 * Where process start times can't be read, a crashed holder whose pid was reused
 * still blocks changes until that process ends or the file is deleted.
 */
export function withStateLock(dir, fn, { timeoutMs = 5000 } = {}) {
  const lock = absolute(statePaths(dir).lock)
  ensureParent(lock)
  const prefix = `${basename(lock)}.`
  const numbers = () => readdirSync(dir).filter((f) => f.startsWith(prefix) && /^\d+$/.test(f.slice(prefix.length))).map((f) => Number(f.slice(prefix.length)))
  const top = () => Math.max(0, ...numbers())
  const deadline = Date.now() + timeoutMs
  const confirmed = new Set()
  let mine = null
  while (mine === null) {
    const n = top()
    let free = n === 0
    try { free ||= isFree(`${lock}.${n}`, confirmed) } catch (err) { if (err.code !== 'ENOENT') throw err }
    if (free && createJsonExclusive(`${lock}.${n + 1}`, owner())) {
      // A slow process can recreate a number that was already used and cleaned up.
      if (top() === n + 1) mine = n + 1
      else rmSync(`${lock}.${n + 1}`, { force: true })
    }
    if (mine === null) {
      if (Date.now() > deadline) throw new Error(`state is locked by another process; if no TurnMesh command is running, delete ${lock}.${n}`)
      pause(15)
    }
  }
  try {
    for (const n of numbers()) if (n < mine) rmSync(`${lock}.${n}`, { force: true })
    activeLocks.add(lock)
    const out = fn()
    if (typeof out?.then === 'function') throw new Error('withStateLock needs a synchronous function')
    return out
  } finally {
    activeLocks.delete(lock)
    writeJsonAtomic(`${lock}.${mine}`, 0)
  }
}

const readAvailability = (dir, { requireLease = false } = {}) => {
  const { availability } = statePaths(dir)
  if (requireLease) {
    let available
    try { available = readStrictJson(availability) } catch {
      throw new LeaseError('identified start requires a readable coordinator lease')
    }
    const lease = available?.coordinator
    if (typeof lease?.token !== 'string' || !lease.token.trim() ||
        typeof lease.current !== 'string' || !lease.current.trim()) {
      throw new LeaseError('identified start requires an active coordinator lease')
    }
    return available
  }
  if (!existsSync(availability)) return {}
  try { return JSON.parse(readFileSync(availability, 'utf8')) || {} } catch { throw new Error(`cannot tell who holds the lease: ${availability} is unreadable`) }
}

/** Throws when the lease file is damaged: unknown must not read as "nobody holds it". */
export const currentLease = (dir) => readAvailability(dir).coordinator || {}

/** Appends events and refreshes the snapshot. Call it inside `withStateLock`. */
export function recordEvents(dir, events) {
  const { log, snapshot } = statePaths(dir)
  const out = events.map((e) => appendEvent(log, e))
  writeJsonAtomic(snapshot, projectState(readEvents(log)))
  return out
}

/** Tasks in progress that this log never dispatched: another coordinator is still acting. */
export function foreignTasks(items, events) {
  const dispatched = new Set(events.filter((e) => e.type === 'task_dispatched').map((e) => e.taskId))
  return items.filter((i) => i.status === 'em_curso' && !dispatched.has(i.id)).map((i) => i.id)
}

const need = (value, message) => {
  if (typeof value !== 'string' || !value.trim()) throw new Error(message)
  return value
}

/** The task list. Damage must stop the caller, never read as an empty list. */
const readTaskList = (dir, { create = false } = {}) => {
  const { pointers } = statePaths(dir)
  if (create && !existsSync(pointers)) return { items: [] } // the first `add` in a new state folder
  let doc
  try { doc = readStrictJson(pointers) } catch (error) {
    if (error.code === 'ENOENT') throw error
    throw new Error('pointers.json is unreadable or invalid JSON/UTF-8')
  }
  if (!Array.isArray(doc?.items)) throw new Error('pointers.json needs an items array')
  return doc
}

// Do not silently replace damaged bytes with Unicode replacement characters.
const readStrictJson = file => JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(file)))
const stored = value => JSON.parse(JSON.stringify(value))

// Task transitions in projectState require a sequence even when a later event supersedes them.
const taskTransitions = new Set(['task_added', 'task_split', 'task_dispatched', 'task_completed',
  'task_failed', 'task_triaged', 'task_status'])

// A heartbeat or handoff may precede the first task in a newly claimed folder.
const beforeFirstTask = history => !history.some(e => taskTransitions.has(e.type) ||
  Object.hasOwn(e, 'startIntentV1') || Object.hasOwn(e, 'attemptV1'))

function readTaskHistory(log) {
  const integrity = inspectEventLog(log)
  if (!integrity.ok && integrity.status !== 'missing') {
    const lines = readFileSync(log, 'utf8').split('\n')
    const details = integrity.findings.filter(({ code, line }) => {
      if (code !== 'invalid_sequence') return true
      const event = JSON.parse(lines[line - 1])
      return Object.hasOwn(event, 'seq') || taskTransitions.has(event.type)
    }).map(({ code, line }) => code + ' at line ' + line)
    if (details.length) throw new Error('coordinator log integrity: ' + details.join('; '))
  }
  return readEvents(log)
}

function replayTasks(history) {
  try { return projectState(history) } catch {
    throw new Error('coordinator replay failed; persisted task state is unknown')
  }
}

/** Under the same lock as the mutation, validate the projections we rely on.
 * Non-task observations may advance the log without changing the task snapshot.
 * Pointer-only legacy/foreign tasks are not reconstructed from replay. */
function assertTaskState(dir, history, doc) {
  const { snapshot } = statePaths(dir)
  const replay = replayTasks(history)
  const problems = new Set()
  if (existsSync(snapshot)) {
    try {
      const saved = readStrictJson(snapshot)
      // Only observations may lack seq. Legacy snapshots can end at any such record.
      const matches = end => isDeepStrictEqual(saved, stored(replayTasks(history.slice(0, end))))
      const valid = saved.lastSeq === 0 ? matches(0)
        : history.findLastIndex((e, i) => e.seq === saved.lastSeq && matches(i + 1)) >= 0
      if (!valid) problems.add('snapshot does not match its replay prefix')
      else if (!isDeepStrictEqual(saved.tasks, stored(replay.tasks))) problems.add('snapshot is stale for task state')
    } catch { problems.add('snapshot is unreadable or invalid') }
  } else if (replay.tasks.length) {
    problems.add('snapshot missing for logged tasks')
  }

  assertPointers(doc, replay, 'coordinator state inconsistent', problems)
  return new Map(replay.tasks.map(t => [t.id, t]))
}

function assertPointers(doc, replay, message, problems = new Set()) {
  const pointers = new Map()
  for (const item of doc.items) {
    if (typeof item?.id !== 'string' || !item.id.trim() || pointers.has(item.id)) {
      problems.add('pointers contain invalid or duplicate task IDs')
    } else pointers.set(item.id, item)
  }
  for (const task of replay.tasks) {
    const item = pointers.get(task.id)
    if (!item) problems.add('pointers missing a logged task')
    else if ((item.status ?? 'pronta') !== task.status) problems.add('pointers disagree with replay status')
    else if (task.status === 'em_curso' && (item.harness ?? null) !== (task.harness ?? null)) {
      problems.add('pointers disagree with replay active harness')
    }
  }
  if (problems.size) throw new Error(message + ': ' + [...problems].join('; '))
}

// Commit all identified starts with the existing pointers rename. Rebuild the
// digest from explicit fields so JSON key order and unrelated telemetry do not matter.
function startDigest(records) {
  if (!records.length) return undefined
  const hash = createHash('sha256')
  for (const e of records) {
    const added = e.type === 'task_added'
    hash.update(JSON.stringify([e.seq, e.type, e.startIntentV1,
      added ? e.task.id : e.taskId, added ? e.task.harness : e.harness]))
  }
  return hash.digest('hex')
}

function isStartReplay(tagged, operationId, ids, harness) {
  need(operationId, 'start needs a nonblank operationId')
  need(harness, 'start needs a harness')
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length ||
      ids.some(id => typeof id !== 'string' || !id.trim())) {
    throw new Error('identified start needs distinct nonblank task ids')
  }
  const previous = tagged.filter(e => e.startIntentV1 === operationId)
  if (!previous.length) return false
  const dispatches = previous.filter(e => e.type === 'task_dispatched')
  if (dispatches.length !== ids.length ||
      dispatches.some((e, i) => e.taskId !== ids[i] || e.harness !== harness)) {
    throw new Error('operationId conflicts with a previous start')
  }
  return true
}

// Only coordinator writers enroll tasks. Seal the history and its accepted
// pointer fields together, including changes that do not affect task status.
function attemptSeal(records, doc) {
  if (!records.length) return undefined
  const ids = new Set(records.map(e => e.taskId))
  const projection = doc.items.filter(t => ids.has(t.id)).map(t =>
    [t.id, t.status, t.harness, t.evidence, t.commit])
  return createHash('sha256').update(JSON.stringify([records, projection])).digest('hex')
}

function managedHistory(history, doc) {
  const rows = history.filter(e => Object.hasOwn(e, 'attemptV1'))
  if (doc.attemptDigestV1 !== attemptSeal(rows, doc)) {
    throw new Error('attempt commit unknown: log and pointers disagree')
  }
  if (rows.length) {
    const enrolled = new Set()
    for (const e of history) {
      if (Object.hasOwn(e, 'attemptV1')) enrolled.add(e.taskId)
      else if (taskTransitions.has(e.type) && (enrolled.has(e.taskId) || enrolled.has(e.task?.id) ||
        enrolled.has(e.parentId) || e.chunks?.some(c => enrolled.has(c.id))))
        throw new Error('untracked transition on a managed task')
    }
  }
  return rows
}

/**
 * Task IDs a successor must account for. Read under the coordinator lock.
 * Local acceptance can end execution while publication or release remains due.
 * Roll receipts up by task only after matching their original attempt epoch.
 * This view never grants dispatch or publication authority.
 */
export function handoffOpenTasks(dir) {
  return handoffCut(dir).openTasks
}

/** Validate legacy starts as well as managed attempts before offering any handoff. Caller holds the writer lock. */
function checkedHistory(dir) {
  const history = readTaskHistory(statePaths(dir).log)
  // Replay ignores orphan transitions and the attempt seal covers tagged rows
  // only. Neither omission is evidence that there is no work left to hand off.
  const known = new Set()
  for (const e of history) {
    if (['attempt_published', 'attempt_released', 'attempt_quarantined'].includes(e.type) && !e.attemptV1) {
      throw new Error('missing attempt binding in handoff history')
    }
    if (e.type === 'task_added') known.add(e.task.id)
    else if (taskTransitions.has(e.type)) {
      const id = e.type === 'task_split' ? e.parentId : e.taskId
      if (!known.has(id)) throw new Error('unknown task in handoff history')
      if (e.type === 'task_split') for (const child of e.chunks) known.add(child.id)
    }
  }
  const doc = readTaskList(dir, { create: beforeFirstTask(history) })
  const rows = managedHistory(history, doc)
  assertTaskState(dir, history, doc)
  if (doc.startDigestV1 !== startDigest(history.filter(e => Object.hasOwn(e, 'startIntentV1')))) {
    throw new Error('start commit unknown: log and pointers disagree on identified starts')
  }

  return { history, doc, rows }
}

export function handoffCut(dir) {
  const { history, doc, rows } = checkedHistory(dir)
  const held = new Map()
  const unpublished = new Map()
  for (const { type, taskId, attemptV1: { epoch } } of rows) {
    const key = JSON.stringify([taskId, epoch])
    if (type === 'task_dispatched') held.set(key, taskId)
    if (type === 'attempt_released') held.delete(key)
    if (type === 'task_completed') unpublished.set(key, taskId)
    if (type === 'attempt_published') unpublished.delete(key)
  }
  const pending = new Set([...held.values(), ...unpublished.values()])
  const openTasks = doc.items.filter(i => i.status === 'em_curso' || pending.has(i.id)).map(i => i.id)
  return { lastSeq: history.findLast(e => e.seq !== undefined)?.seq ?? 0, openTasks }
}

// A private publisher owns the entire directory. A partial batch cannot prove
// that the remaining work or its reservations are safe to forget.
function readBatch(dir, ids, strict) {
  if (!activeLocks.has(absolute(statePaths(dir).lock))) throw new Error('batch needs the writer lock')
  const { history, doc } = checkedHistory(dir)
  const order = Array.isArray(ids) ? [...ids] : []
  const byId = new Map(order.map(id => [id, null]))
  if (!order.length || order.length !== byId.size || order.length !== doc.items.length ||
      !doc.items.every(t => byId.has(t.id))) throw new Error('batch identity mismatch')

  const prefix = history.findLastIndex(e => e.type === 'task_completed') + 1
  const proofs = new Map()
  const enrolled = new Set()
  for (const [index, e] of history.entries()) {
    if (e.seq !== index + 1 || Object.hasOwn(e, 'startIntentV1')) throw new Error('invalid batch prefix')
    if (e.type === 'task_added' && !Object.hasOwn(e, 'attemptV1') && byId.has(e.task.id) && !enrolled.has(e.task.id)) {
      enrolled.add(e.task.id)
      continue
    }
    const { taskId: id, attemptV1: binding, type, commit, evidence } = e
    const a = byId.get(id)
    if (!enrolled.has(id) || binding?.taskId !== id || binding.epoch !== 1)
      throw new Error('foreign batch receipt or epoch')
    if (type === 'task_dispatched' && !a && isDeepStrictEqual(binding, assignment(binding)) &&
        binding.harness === e.harness && e.quarantinedEpoch === null) {
      byId.set(id, { binding, published: false, released: false })
      continue
    }
    if (!a || !isDeepStrictEqual(a.binding, binding)) throw new Error('batch binding mismatch')
    if (type === 'task_completed' && !a.commit && commitId(commit) && commit.length === binding.base.length) {
      a.commit = commit
      a.evidence = need(evidence, 'missing batch evidence')
      continue
    }
    if (!a.commit || (strict && index < prefix)) throw new Error('invalid receipt order')
    const row = { seq: e.seq, at: need(e.at, 'missing receipt time'), type, taskId: id, attemptV1: binding }
    if (type === 'attempt_published' && isDeepStrictEqual(e, { ...row, commit }) && !a.published && commit === a.commit) {
      a.published = true
    } else if (type === 'attempt_released' && !a.released &&
        isDeepStrictEqual(e, { ...row, disposition: e.disposition, proof: e.proof }) &&
        (strict ? a.published && e.disposition === 'stopped' : ['stopped', 'isolated'].includes(e.disposition))) {
      proofs.set(id, need(e.proof, 'missing receipt proof'))
      a.released = true
    } else throw new Error('invalid or repeated receipt')
  }
  for (const t of doc.items) {
    const a = byId.get(t.id)
    if (!a?.commit || t.status !== 'concluida' || t.commit !== a.commit ||
        t.evidence !== a.evidence || t.harness !== a.binding.harness)
      throw new Error('batch needs one complete acceptance per task')
  }
  const attempts = [...byId.values()]
  const openTasks = order.filter(id => !byId.get(id).published || !byId.get(id).released)
  const cut = { lastSeq: history.length, openTasks, attempts }
  if (!strict) return cut
  const digest = createHash('sha256').update(JSON.stringify([order, history.slice(0, prefix)])).digest('hex')
  return { ...cut, checkpoint: { lastSeq: prefix, digest },
    unpublished: order.filter(id => !byId.get(id).published),
    held: order.filter(id => !byId.get(id).released), receiptProofs: Object.fromEntries(proofs) }
}

export function acceptedBatchCut(dir, ids) {
  return readBatch(dir, ids, false)
}

export function beginPublisherBatch(dir, ids) {
  const progress = readBatch(dir, ids, true)
  if (progress.lastSeq !== progress.checkpoint.lastSeq) throw new Error('checkpoint already has receipts')
  return progress
}

// Require synchronous data, including nested bindings. Equality by itself can
// invoke getters and overlook non-enumerable fields on a thenable.
function exactRecord(value, expected) {
  if (value instanceof Promise) { value.catch(() => {}); return false }
  if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
      Reflect.ownKeys(value).length !== Object.keys(expected).length) return false
  return Object.entries(expected).every(([key, want]) => {
    const field = Object.getOwnPropertyDescriptor(value, key)
    return field?.enumerable && Object.hasOwn(field, 'value') &&
      (typeof want === 'object' ? exactRecord(field.value, want) : field.value === want)
  })
}

export function publisherProgress(dir, ids, checkpoint) {
  const progress = readBatch(dir, ids, true)
  if (!exactRecord(checkpoint, progress.checkpoint)) throw new Error('publisher checkpoint mismatch')
  return progress
}

// Return a fresh, bounded copy. Result metadata never supplies identity.
function assignment(source) {
  const { taskId, operationId, epoch, harness, slot, artifact, digest, base, target } = source ?? {}
  for (const value of [taskId, operationId, harness, slot, artifact, target])
    need(value, 'incomplete attempt binding')
  if (!Number.isSafeInteger(epoch) || epoch < 1 || typeof digest !== 'string' ||
      !/^[0-9a-f]{64}$/.test(digest) || !commitId(base)) throw new Error('invalid attempt binding')
  return { taskId, operationId, epoch, harness, slot, artifact, digest, base, target }
}

const commitId = id => typeof id === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id) && !/^0+$/.test(id)

/**
 * Opt-in privileged API. Install the synchronous readers and publisher on
 * the coordinator, never in the worker. resolve() verifies the action and
 * identifies the delivery channel independently of the submitted payload.
 */
export function manageAttempt(dir, { token, resolve, compareAndSwap }) {
  return transitionAttempt(dir, { token, resolve, compareAndSwap })
}

// A distinct, read-only port. A missing or inconclusive read cannot enter the publisher.
export function confirmPublication(dir, { token, resolve, ids, checkpoint, readReceipt }) {
  return transitionAttempt(dir, { token, resolve }, { ids, checkpoint, readReceipt })
}

function transitionAttempt(dir, { token, resolve, compareAndSwap }, confirmation = null) {
  return withStateLock(dir, () => {
    const checkLease = expected => {
      const state = readAvailability(dir, { requireLease: true })
      const g = state.coordinator
      if (token !== g.token || recoveryPending(g)) throw new LeaseError('managed attempt needs the current lease')
      // The strict reader already requires current and token. Only those two fields are legacy.
      const fields = Object.keys(g).length
      const custody = fields === 4 && g.recoveryOrigin && g.custodySeal && g.token.startsWith(CUSTODY_PREFIX)
      if (fields !== 2 && !custody && (!validSessionGrant(g) || g.deliveryPending ||
          !sessionEligible(state, g.current, g.sessionId))) throw new LeaseError('invalid session grant')
      if (expected && !isDeepStrictEqual(g, expected)) throw new LeaseError('holder changed')
      return state
    }
    const initial = checkLease().coordinator
    if (confirmation) {
      const { checkpoint } = publisherProgress(dir, confirmation.ids, confirmation.checkpoint)
      const manifest = createHash('sha256').update(JSON.stringify(checkpoint)).digest('hex')
      if (initial.recoveryOrigin && initial.recoveryOrigin.manifest !== manifest) throw new LeaseError('wrong recovery manifest')
    }
    const { log, pointers } = statePaths(dir)
    const history = readTaskHistory(log)
    const doc = readTaskList(dir)
    const logged = assertTaskState(dir, history, doc)
    const tagged = history.filter(e => Object.hasOwn(e, 'startIntentV1'))
    if (doc.startDigestV1 !== startDigest(tagged)) throw new Error('start commit unknown')
    const rows = managedHistory(history, doc)
    const request = resolve()
    if (confirmation && request instanceof Promise) request.catch(() => {})
    if (request?.verified !== true || typeof request.then === 'function') throw new Error('authority unverified')
    const { action, commit, evidence, disposition, proof } = request
    if ((action === 'confirmPublication') !== Boolean(confirmation)) throw new Error('wrong attempt entry')
    const binding = assignment(request.binding)
    if (confirmation && !exactRecord(request.binding, binding)) throw new Error('invalid confirmation binding')
    const { taskId, operationId, epoch, harness, slot, artifact, digest, base, target } = binding
    const available = checkLease(initial)
    const task = doc.items.find(t => t.id === taskId)
    const replay = logged.get(taskId)
    if (!task || !replay) throw new Error('managed task must be logged')
    const own = rows.filter(e => e.taskId === taskId)
    const starts = own.filter(e => e.type === 'task_dispatched')
    const latest = starts.at(-1)?.attemptV1
    const events = own.filter(e => e.attemptV1.epoch === epoch)
    const has = type => events.some(e => e.type === type)
    const current = latest?.epoch === epoch
    const accepted = events.find(e => e.type === 'task_completed')
    const active = current && task.status === 'em_curso' && !accepted && !has('task_status')
    const at = new Date().toISOString()
    const last = history.findLast(e => e.seq !== undefined)?.seq ?? 0
    if (!Number.isSafeInteger(last + 1)) throw new Error('coordinator log sequence exhausted')

    const save = (status, type, fields) => {
      // A destination may already have applied the effect. Never infer a receipt on drift.
      checkLease(initial)
      // Blank physical lines do not advance a managed event sequence.
      const seq = Math.max(history.length, last) + 1
      const [entry] = recordEvents(dir, [{ seq, type, taskId, attemptV1: binding, at, ...fields }])
      doc.attemptDigestV1 = attemptSeal([...rows, entry], doc)
      doc.updated_at = at
      writeJsonAtomic(pointers, doc)
      return { status, binding }
    }

    if (action === 'dispatch') {
      if (events.length && isDeepStrictEqual(events[0].attemptV1, binding)) return { status: 'replayed', binding }
      const fresh = replay.status === 'pronta' && !replay.attempts && !replay.evidence &&
        task.commit == null && task.evidence == null && !history.some(e => e.taskId === taskId && e.type === 'task_completed')
      const finished = own.some(e => e.type === 'task_completed')
      if (epoch !== (latest?.epoch ?? 0) + 1 || finished || (!latest && !fresh))
        throw new Error('expected next epoch on an unfinished task')
      if (latest && (target !== latest.target || (operationId === latest.operationId
        ? digest !== latest.digest || base !== latest.base
        : starts.some(e => e.attemptV1.operationId === operationId)))) throw new Error('conflicting intent')
      const tool = available.harnesses?.[harness]
      const until = readResetTime(tool?.until)
      if (tool?.enabled === false || (tool?.available === false && (until === null || until > Date.parse(at))))
        throw new Error('managed harness unavailable')
      const held = new Set()
      for (const row of rows) {
        const prior = row.attemptV1
        if (prior.artifact === artifact) throw new Error('attempt artifact reused')
        if (row.type === 'task_dispatched') held.add(prior.slot)
        if (row.type === 'attempt_released') held.delete(prior.slot)
      }
      if (held.has(slot)) throw new Error('slot still reserved')
      Object.assign(task, { status: 'em_curso', harness, startedAt: at, started_at: at })
      delete task.block
      return save('dispatched', 'task_dispatched', { harness, quarantinedEpoch: latest?.epoch ?? null })
    }

    if (!events.length || !isDeepStrictEqual(events[0].attemptV1, binding)) throw new Error('unknown attempt')
    if (action === 'cancel' && active) {
      Object.assign(task, { status: 'bloqueada', block: 'attempt quarantined' })
      return save('quarantined', 'task_status', { status: task.status, reason: task.block })
    }
    if (action === 'release' && !active && !has('attempt_released')) {
      if (initial.recoveryOrigin && (!has('attempt_published') || disposition !== 'stopped')) throw new LeaseError('unverified recovery release')
      if (!['stopped', 'isolated'].includes(disposition)) throw new Error('unconfirmed cessation')
      return save('released', 'attempt_released', { disposition, proof: need(proof, 'missing release proof') })
    }
    if (action === 'accept') {
      if (!commitId(commit) || commit.length !== base.length) throw new Error('invalid candidate')
      if (!active) return save('quarantined', 'attempt_quarantined', { commit,
        reason: !current ? 'superseded' : accepted ? 'duplicate' : 'cancelled' })
      need(evidence, 'missing accepted evidence')
      Object.assign(task, { status: 'concluida', finishedAt: at, evidence, commit })
      return save('accepted', 'task_completed', { commit, evidence })
    }
    if ((confirmation || action === 'publish') && current && accepted && !has('attempt_published') &&
        accepted.commit === commit && accepted.evidence === evidence) {
      if (confirmation) {
        const receipt = confirmation.readReceipt?.({ ...binding }, commit)
        const expected = { binding, commit, head: commit, marker: commit,
          final: 'APPLIED_FINAL', inTransit: false, refused: false }
        if (!exactRecord(receipt, expected)) throw new Error('publication unconfirmed')
      } else if (compareAndSwap({ ...binding }, commit) !== true) throw new Error('publication unconfirmed')
      return save('published', 'attempt_published', { commit })
    }
    throw new Error('attempt transition refused')
  })
}

/** Legacy calls return tasks. Identified starts acknowledge a commit with current tasks. */
export function changeTasks(dir, change, { token = null, now = () => new Date().toISOString() } = {}) {
  const { action, item = null, harness = null, note = null, link = null, operationId } = change
  let { ids = [] } = change
  const identified = 'operationId' in change
  const { log, pointers } = statePaths(dir)
  return withStateLock(dir, () => {
    const available = readAvailability(dir, { requireLease: identified })
    try { assertLease(available.coordinator, token) } catch (err) { throw new LeaseError(err.message) }
    if (identified && action !== 'start') throw new Error('operationId is only supported for start')
    const history = readTaskHistory(log)
    // Once task history exists, missing pointers must stop the writer.
    const doc = readTaskList(dir, { create: action === 'add' && beforeFirstTask(history) })
    const logged = assertTaskState(dir, history, doc)
    const tagged = history.filter(e => Object.hasOwn(e, 'startIntentV1'))
    if (doc.startDigestV1 !== startDigest(tagged)) {
      throw new Error('start commit unknown: log and pointers disagree on identified starts')
    }
    const enrolled = new Set(managedHistory(history, doc).map(e => e.taskId))
    if (enrolled.size && (action === 'add' ? enrolled.has(item?.id) : [...ids].some(id => enrolled.has(id))))
      throw new Error('use managed attempt transitions for enrolled tasks')
    const replayed = identified && isStartReplay(tagged, operationId, ids, harness)
    if (action === 'add') {
      need(item?.id, 'add needs an item with an id')
      const i = doc.items.findIndex((x) => x.id === item.id)
      if (i >= 0) doc.items[i] = { ...doc.items[i], ...item }
      else doc.items.push(item)
      ids = [item.id]
    }
    if (!ids.length) throw new Error(`${action} needs at least one task id`)
    const tasks = [...new Set(ids)].map((id) => {
      const task = doc.items.find((i) => i.id === id)
      if (!task) throw new Error(`task not found: ${id}`)
      return task
    })
    if (replayed) return { operationId, replayed, tasks }
    const at = now()
    const events = []
    if (action === 'start') {
      need(harness, 'start needs a harness')
      const entry = available.harnesses?.[harness]
      if (entry?.enabled === false) throw new Error(`${harness} is disabled`)
      const until = readResetTime(entry?.until)
      if (entry?.available === false && (until === null || until > Date.parse(at))) throw new Error(`${harness} is unavailable${entry.until ? ` until ${entry.until}` : ''}`)
      for (const t of tasks) {
        Object.assign(t, { status: 'em_curso', harness, startedAt: at, started_at: at })
        events.push({ type: 'task_dispatched', taskId: t.id, harness, at })
      }
    } else if (action === 'close') {
      need(note, 'close needs evidence')
      for (const t of tasks) {
        Object.assign(t, { status: 'concluida', evidence: note, finishedAt: at })
        events.push({ type: 'task_completed', taskId: t.id, evidence: note, at })
      }
    } else if (action === 'block') {
      need(note, 'block needs a reason')
      for (const t of tasks) {
        Object.assign(t, { status: 'bloqueada', block: note })
        events.push({ type: 'task_status', taskId: t.id, status: t.status, reason: note, at })
      }
    } else if (action === 'wait') {
      need(note, 'wait needs a label')
      for (const t of tasks) {
        Object.assign(t, { status: 'aguardando_externo', externalDep: { kind: 'github', label: note, url: link } })
        events.push({ type: 'task_status', taskId: t.id, status: t.status, reason: note, at })
      }
    } else if (action === 'ready') {
      for (const t of tasks) {
        t.status = 'pronta'
        delete t.startedAt
        delete t.started_at
        if (harness) t.harness = harness
        events.push({ type: 'task_status', taskId: t.id, status: t.status, harness, at })
      }
    } else if (action === 'add') {
      const [t] = tasks
      const seen = logged.get(t.id) ?? { status: 'pronta', harness: t.harness }
      const status = t.status ?? seen.status
      const reason = status === 'bloqueada' ? t.block : status === 'aguardando_externo' ? t.externalDep?.label : null
      const harness = t.harness ?? seen.harness
      if (status !== seen.status || (reason ?? null) !== (seen.block ?? null) || (harness ?? null) !== (seen.harness ?? null)) events.push({ type: 'task_status', taskId: t.id, status, reason, harness, at })
    } else {
      throw new Error(`unknown action: ${action}`)
    }
    if (['start', 'close', 'wait', 'ready'].includes(action)) for (const t of tasks) delete t.block // resolved
    const added = tasks.filter((t) => !logged.has(t.id)).map((t) => ({ type: 'task_added', at, task: { id: t.id, title: t.title, kind: t.kind, harness: t.harness, project: t.project } }))
    doc.updated_at = at
    const pending = [...added, ...events]
    if (action === 'add') assertPointers(doc, replayTasks([...history, ...stored(pending)]), 'add would make state inconsistent')
    const lastSeq = history.findLast(e => e.seq !== undefined)?.seq ?? 0
    if (!Number.isSafeInteger(lastSeq + pending.length)) throw new Error('coordinator log sequence exhausted')
    const unnumberedTail = history.at(-1)?.seq === undefined
    // appendEvent sees only the final record and line count. Preserve a higher sequence across a gap.
    if (unnumberedTail && pending.length && lastSeq > history.length) pending[0].seq = lastSeq + 1
    // A metadata-only edit must not replace a valid snapshot with one lacking lastSeq.
    if (identified) {
      for (const event of pending) event.startIntentV1 = operationId
      const records = recordEvents(dir, pending)
      doc.startDigestV1 = startDigest([...tagged, ...records])
    } else if (pending.length || !unnumberedTail) recordEvents(dir, pending)
    writeJsonAtomic(pointers, doc)
    return identified ? { operationId, replayed, tasks } : tasks
  })
}

const uuid = v => typeof v === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v)

export function validSessionGrant(g) {
  return g?.grantVersion === 2 && Object.keys(g).length === 6 && typeof g.deliveryPending === 'boolean' &&
    typeof g.current === 'string' && !!g.current.trim() && typeof g.sessionId === 'string' && !!g.sessionId.trim() &&
    uuid(g.token) && uuid(g.grantId) && g.token !== g.grantId
}

export function sessionEligible(doc, tool, session) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return false
  const { harnesses: tools = {} } = doc
  if (!tools || typeof tools !== 'object' || Array.isArray(tools)) return false
  if (!Object.hasOwn(tools, tool)) return true
  const entry = tools[tool]
  return entry && typeof entry === 'object' && !Array.isArray(entry) &&
    (session === undefined || entry.sessionId === undefined || entry.sessionId === session) &&
    rankSuccessors([{ enabled: true, available: true, start: 'manual', ...entry, harness: tool }]).ranked.length === 1
}

/**
 * Gives `tool` the coordinator role, only if nobody holds it. The token returned
 * here is its one delivery: no refusal or status repeats it.
 */
export function claimCoordinator(dir, tool, options = {}) {
  need(tool, 'claim needs a tool')
  const sessionId = 'sessionId' in options ? need(Object.getOwnPropertyDescriptor(options, 'sessionId')?.value, 'invalid session') : undefined
  return withStateLock(dir, () => {
    const path = statePaths(dir).availability
    let available
    try { available = sessionId !== undefined && existsSync(path) ? readStrictJson(path) : readAvailability(dir) }
    catch { throw new Error('cannot tell who holds the lease: availability is unreadable') }
    if (!available) throw new LeaseError('session enrollment refused')
    const held = available.coordinator
    if (recoveryPending(held)) throw new LeaseError('reserved custody')
    // Anything but an empty entry counts as held: unknown must not read as free.
    if (held && (typeof held !== 'object' || held.current || held.token)) throw new LeaseError(`the coordinator role is already held${held.current ? ` by ${held.current}` : ''}; nothing changed`)
    if (available.harnesses?.[tool]?.enabled === false) throw new Error(`${tool} is disabled`)
    const token = randomUUID()
    const grant = { current: tool, token }
    if (sessionId !== undefined) {
      if (held != null || !sessionEligible(available, tool, sessionId)) throw new LeaseError('session enrollment refused')
      Object.assign(grant, { grantVersion: 2, deliveryPending: false, grantId: randomUUID(), sessionId })
    }
    writeJsonAtomic(path, { ...available, coordinator: grant })
    return { coordinator: tool, token }
  })
}

export function coordinatorStatus(dir) {
  const { log, pointers } = statePaths(dir)
  const lease = currentLease(dir)
  const items = existsSync(pointers) ? readTaskList(dir).items : []
  const events = readEvents(log)
  return {
    coordinator: lease.current ?? null,
    ...(recoveryPending(lease) ? { recoveryPending: true } : {}),
    ...(lease.deliveryPending ? { deliveryPending: true } : {}),
    fenced: Boolean(lease.token), // the token itself is a credential for changing state, so it is never printed
    sessionId: lease.sessionId ?? null,
    lastSeq: events.at(-1)?.seq ?? 0,
    active: items.filter((i) => i.status === 'em_curso').map((i) => ({ id: i.id, harness: i.harness ?? null })),
    foreign: foreignTasks(items, events)
  }
}
