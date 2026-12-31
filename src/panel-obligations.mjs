import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual as same } from 'node:util'
import { projectState } from './events.mjs'

const text = v => typeof v === 'string' && v.trim()
const read = file => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(file))
function check(ok) { if (!ok) throw Error('insufficient managed evidence') }
const transition = /^task_(added|split|dispatched|completed|failed|triaged|status)$/

// Mirror the Core attemptDigestV1 commit boundary without taking a writer lock.
function project(doc, log, snapshot) {
  const rows = log.filter(e => Object.hasOwn(e, 'attemptV1'))
  const ids = new Set(rows.map(e => e.taskId))
  const enrolled = doc.items.filter(t => ids.has(t.id))
  const fields = enrolled.map(t => [t.id, t.status, t.harness, t.evidence, t.commit])
  check(rows.length && enrolled.length === ids.size &&
    createHash('sha256').update(JSON.stringify([rows, fields])).digest('hex') === doc.attemptDigestV1)
  const replay = events => JSON.parse(JSON.stringify(projectState(events)))
  const { tasks } = replay(log), saved = JSON.parse(read(snapshot))
  check(same(saved.tasks, tasks) && log.findLastIndex((e, i) =>
    e.seq === saved.lastSeq && same(saved, replay(log.slice(0, i + 1)))) >= 0)
  const pointers = new Map(doc.items.map(t => [t.id, t]))
  check(pointers.size === doc.items.length && doc.items.every(t => text(t.id)))
  for (const t of tasks) {
    const p = pointers.get(t.id)
    check(p && (p.status ?? 'pronta') === t.status && (t.status !== 'em_curso' || (p.harness ?? null) === (t.harness ?? null)))
  }
  const byTask = new Map(), known = new Set(), starts = createHash('sha256')
  let identified = false, seq = 0
  for (const e of log) {
    const { taskId: id, attemptV1: b, type } = e
    const changes = transition.test(type)
    if (type === 'task_added') known.add(e.task.id)
    else if (changes) check(known.has(type === 'task_split' ? e.parentId : id))
    if (type === 'task_split') for (const c of e.chunks) known.add(c.id)
    if (Object.hasOwn(e, 'startIntentV1')) {
      const t = type === 'task_added' ? e.task : { id, harness: e.harness }
      starts.update(JSON.stringify([e.seq, type, e.startIntentV1, t.id, t.harness]))
      identified = true
    }
    if (b || changes || e.seq !== undefined) {
      check(Number.isSafeInteger(e.seq) && e.seq > seq)
      seq = e.seq
    }
    if (!Object.hasOwn(e, 'attemptV1')) {
      check(!type.startsWith('attempt_'))
      if (changes) check(!byTask.has(id) && !byTask.has(e.task?.id) &&
        !byTask.has(e.parentId) && !e.chunks?.some(c => byTask.has(c.id)))
      continue
    }
    check(b?.taskId === id && text(id) && text(b.operationId) && Number.isSafeInteger(b.epoch))
    const epochs = byTask.get(id) ?? [], last = epochs.at(-1)
    if (type === 'task_dispatched') {
      check(b.epoch === epochs.length + 1 && !last?.commit && e.harness === b.harness)
      if (last) last.quarantined = true
      epochs.push({ binding: b, held: true })
      byTask.set(id, epochs)
      continue
    }
    const a = epochs[b.epoch - 1]
    check(a && same(a.binding, b))
    const eligible = a === last && !a.commit && !a.cancelled
    if (type === 'task_status' && eligible && e.status === 'bloqueada') a.cancelled = a.quarantined = true
    else if (type === 'attempt_quarantined' && !eligible) a.quarantined = true
    else if (type === 'task_completed' && eligible && text(e.commit) && text(e.evidence))
      Object.assign(a, { commit: e.commit, evidence: e.evidence })
    else if (type === 'attempt_published' && a.commit && !a.published && e.commit === a.commit) a.published = true
    else if (type === 'attempt_released' && !eligible && a.held && text(e.proof) &&
      ['stopped', 'isolated'].includes(e.disposition)) a.held = false
    else check(false)
  }
  check(doc.startDigestV1 === (identified ? starts.digest('hex') : undefined))
  const counts = { known: true, accepted: 0, unpublished: 0, held: 0, quarantined: 0 }
  for (const t of enrolled) {
    const attempts = byTask.get(t.id), last = attempts.at(-1)
    const accepted = Boolean(last.commit), published = accepted ? !!last.published : null
    check(t.harness === last.binding.harness &&
      t.status === (accepted ? 'concluida' : last.cancelled ? 'bloqueada' : 'em_curso') &&
      (!accepted || (t.commit === last.commit && t.evidence === last.evidence)))
    const held = attempts.filter(a => a.held).length
    const quarantined = attempts.filter(a => a.quarantined).length
    t.obligation = { known: true, accepted, published, held, quarantined, epochs: attempts.length,
      open: held > 0 || published === false }
    if (accepted) counts.accepted++
    if (published === false) counts.unpublished++
    counts.held += held
    counts.quarantined += quarantined
  }
  return counts
}

// One input set per response. Never project receipts from the short Pulse window.
export function panelWork(paths) {
  const log = [], managed = e => Object.hasOwn(e, 'attemptV1') || e.type.startsWith('attempt_')
  let pointers = [], doc = { items: [] }, raw = '', damaged = false
  try {
    try { doc = JSON.parse(read(paths.pointers)) } catch (e) { damaged = e.code !== 'ENOENT' }
    if (Array.isArray(doc?.items) && doc.items.every(t => t && typeof t === 'object' && !Array.isArray(t))) pointers = doc.items
    else damaged = true
    for (const t of pointers) delete t.obligation
    try { raw = read(paths.log) } catch (e) { if (e.code !== 'ENOENT') throw e }
    for (const line of raw.split('\n')) if (!/^[ \t\r]*$/.test(line)) {
      try {
        const event = JSON.parse(line)
        check(text(event?.type))
        log.push(event)
      } catch { damaged = true }
    }
    check(!damaged)
    if (!Object.hasOwn(doc, 'attemptDigestV1') && !log.some(managed)) return { pointers, log }
    return { pointers, log, obligations: project(doc, log, paths.snapshot) }
  } catch {
    const ids = new Set(log.filter(managed).flatMap(e => [e.taskId, e.attemptV1?.taskId]).filter(text))
    const unassigned = !ids.size && Object.hasOwn(doc ?? {}, 'attemptDigestV1')
    for (const t of pointers) if (unassigned || ids.has(t.id)) t.obligation = { known: false }
    return { pointers, log, obligations: { known: false, unknownIds: [...ids] } }
  }
}
