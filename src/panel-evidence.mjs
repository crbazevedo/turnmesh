// Read-only input boundary. Never repair a log or turn partial records into receipts.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { projectState } from './events.mjs'

const text = s => typeof s === 'string' && s.trim()
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const decode = bytes => decoder.decode(bytes)
const tagged = e => Object.hasOwn(e, 'attemptV1')
const managed = e => tagged(e) || e.type.startsWith('attempt_')

// Attribute uncertainty from every surviving source, even if one task has lost
// all its managed events. Keep a normal close only with positive local evidence.
function uncertain(pointers, log, snapshot, replay) {
  const ids = new Set(), enrolled = new Set(), closes = new Map(), added = new Map()
  for (const e of log) {
    if (managed(e)) {
      for (const id of [e.taskId, e.attemptV1?.taskId]) if (text(id)) enrolled.add(id)
    }
    if (e.type === 'task_added' && text(e.task?.id)) {
      ids.add(e.task.id)
      if (Number.isSafeInteger(e.seq) && e.seq > 0) added.set(e.task.id, e.seq)
    }
    if (text(e.taskId) && e.type.startsWith('task_')) ids.add(e.taskId)
    if (e.type === 'task_completed') {
      if (!managed(e) && !Object.hasOwn(e, 'commit') && added.get(e.taskId) < e.seq &&
        Number.isSafeInteger(e.seq) && e.seq > 0 && text(e.at) && text(e.evidence)) closes.set(e.taskId, e)
    }
  }
  for (const id of enrolled) ids.add(id)
  const seen = new Set()
  for (const t of pointers) seen.has(t.id) ? enrolled.add(t.id) : seen.add(t.id)
  for (const t of [...replay, ...(Array.isArray(snapshot?.tasks) ? snapshot.tasks : [])]) {
    if (!text(t?.id)) continue
    ids.add(t.id)
    if (t.status !== 'concluida' || t.evidence !== closes.get(t.id)?.evidence) closes.delete(t.id)
  }
  for (const t of pointers) {
    const close = replay.length && closes.get(t.id)
    if (!enrolled.has(t.id) && close && t.status === 'concluida' && t.commit == null &&
      t.finishedAt === close.at && t.evidence === close.evidence) {
      ids.delete(t.id)
      delete t.obligation
    } else {
      ids.add(t.id)
      t.obligation = { known: false }
    }
  }
  return { pointers, log, obligations: { known: false, unknownIds: [...ids] } }
}

export function readPanelWork(paths, project) {
  const log = []
  let doc = { items: [] }, pointers = [], snapshot, damaged = false
  try {
    doc = JSON.parse(decode(readFileSync(paths.pointers)))
    if (!Array.isArray(doc?.items)) damaged = true
    else {
      pointers = doc.items.filter(t => text(t?.id))
      if (pointers.length !== doc.items.length || new Set(pointers.map(t => t.id)).size !== pointers.length) damaged = true
      for (const t of pointers) delete t.obligation
    }
  } catch (e) { damaged = e.code !== 'ENOENT' }
  try {
    const bytes = readFileSync(paths.log)
    for (let start = 0; start < bytes.length;) {
      const lf = bytes.indexOf(10, start), end = lf === -1 ? bytes.length : lf
      const line = bytes.subarray(start, end)
      start = end + 1
      try {
        const raw = decode(line)
        if (/^[ \t\r]*$/.test(raw)) continue
        const event = JSON.parse(raw)
        if (text(event?.type)) log.push(event)
        else damaged = true
      } catch { damaged = true }
    }
  } catch (e) { if (e.code !== 'ENOENT') damaged = true }
  try { snapshot = JSON.parse(decode(readFileSync(paths.snapshot))) } catch (e) { if (e.code !== 'ENOENT') damaged = true }
  let replay = []
  try {
    replay = projectState(log).tasks
    const current = new Map(pointers.map(t => [t.id, t.status ?? 'pronta']))
    const matches = t => current.get(t.id) === t.status && current.has(t.id)
    if (!damaged && !Object.hasOwn(doc, 'attemptDigestV1') && !log.some(managed) &&
      !log.some(e => e.type === 'task_dispatched' && !current.has(e.taskId)) &&
      replay.every(matches) && (!snapshot || snapshot.tasks.every(matches))) return { pointers, log }
    // Match the Core attempt seal before handing data to the stricter task projector.
    const rows = log.filter(tagged), ids = new Set(rows.map(e => e.taskId))
    const tasks = pointers.filter(t => ids.has(t.id))
    const fields = tasks.map(t => [t.id, t.status, t.harness, t.evidence, t.commit])
    const seal = createHash('sha256').update(JSON.stringify([rows, fields])).digest('hex')
    if (!damaged && snapshot && rows.length && tasks.length === ids.size && seal === doc.attemptDigestV1)
      return { pointers, log, obligations: project(doc, log, snapshot, tasks) }
  } catch { /* An unreadable snapshot or rejected replay leaves obligations unresolved. */ }
  return uncertain(pointers, log, snapshot, replay)
}
