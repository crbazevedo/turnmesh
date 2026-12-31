import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual as same } from 'node:util'
import { projectState } from './events.mjs'

const text = v => typeof v === 'string' && v.trim()
const read = file => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(file))
function check(ok) {
  if (!ok) throw Error('insufficient managed evidence')
}

// Mirror the Core attemptDigestV1 commit boundary without taking a writer lock.
function project(doc, log, snapshot) {
  const rows = log.filter(e => Object.hasOwn(e, 'attemptV1'))
  const ids = new Set(rows.map(e => e.taskId))
  const enrolled = doc.items.filter(t => ids.has(t.id))
  const fields = enrolled.map(t => [t.id, t.status, t.harness, t.evidence, t.commit])
  check(rows.length && enrolled.length === ids.size &&
    createHash('sha256').update(JSON.stringify([rows, fields])).digest('hex') === doc.attemptDigestV1)
  const tasks = JSON.parse(JSON.stringify(projectState(log).tasks))
  const saved = JSON.parse(read(snapshot))
  const end = log.findLastIndex(e => e.seq === saved.lastSeq)
  check(end >= 0 && same(saved.tasks, tasks) &&
    same(saved, JSON.parse(JSON.stringify(projectState(log.slice(0, end + 1))))))
  const replay = new Map(tasks.map(t => [t.id, t]))
  const byTask = new Map()
  let seq = 0
  for (const e of log) {
    const { taskId: id, attemptV1: b, type } = e
    if (b || e.seq !== undefined) {
      check(Number.isSafeInteger(e.seq) && e.seq > seq)
      seq = e.seq
    }
    if (!Object.hasOwn(e, 'attemptV1')) {
      check(!type.startsWith('attempt_'))
      if (type.startsWith('task_')) check(!byTask.has(id) && !byTask.has(e.task?.id) &&
        !byTask.has(e.parentId) && !e.chunks?.some(c => byTask.has(c.id)))
      continue
    }
    check(b?.taskId === id && text(id) && text(b.operationId) && Number.isSafeInteger(b.epoch))
    const epochs = byTask.get(id) ?? []
    const last = epochs.at(-1)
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
    else if (type === 'task_completed' && eligible && text(e.commit) && text(e.evidence)) {
      a.commit = e.commit
      a.evidence = e.evidence
    } else if (type === 'attempt_published' && a.commit && !a.published && e.commit === a.commit) a.published = true
    else if (type === 'attempt_released' && !eligible && a.held && text(e.proof) &&
      ['stopped', 'isolated'].includes(e.disposition)) a.held = false
    else check(false)
  }
  const counts = { known: true, accepted: 0, unpublished: 0, held: 0, quarantined: 0 }
  for (const t of enrolled) {
    const attempts = byTask.get(t.id), last = attempts.at(-1)
    const accepted = Boolean(last.commit), published = accepted ? !!last.published : null
    check(t.status === replay.get(t.id)?.status && t.harness === last.binding.harness &&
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
  const log = []
  let pointers = []
  try {
    let doc = { items: [] }, raw = ''
    try { doc = JSON.parse(read(paths.pointers)) } catch (e) { if (e.code !== 'ENOENT') throw e }
    check(Array.isArray(doc?.items) && doc.items.every(t => t && typeof t === 'object' && !Array.isArray(t)))
    pointers = doc.items
    for (const t of pointers) delete t.obligation
    try { raw = read(paths.log) } catch (e) { if (e.code !== 'ENOENT') throw e }
    let damaged = false
    for (const line of raw.split('\n')) if (line.trim()) {
      try {
        const event = JSON.parse(line)
        check(text(event?.type))
        log.push(event)
      } catch { damaged = true }
    }
    check(!damaged)
    if (!Object.hasOwn(doc, 'attemptDigestV1') && !log.some(e => Object.hasOwn(e, 'attemptV1') || e.type.startsWith('attempt_')))
      return { pointers, log }
    check(new Set(pointers.map(t => t.id)).size === pointers.length)
    return { pointers, log, obligations: project(doc, log, paths.snapshot) }
  } catch {
    for (const t of pointers) t.obligation = { known: false }
    return { pointers, log, obligations: { known: false } }
  }
}
