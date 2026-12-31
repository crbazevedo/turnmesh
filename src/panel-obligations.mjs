import { createHash } from 'node:crypto'
import { readPanelWork } from './panel-evidence.mjs'
import { isDeepStrictEqual as same } from 'node:util'
import { projectState } from './events.mjs'

const text = v => typeof v === 'string' && v.trim()
function check(ok) { if (!ok) throw Error('insufficient managed evidence') }
const transition = /^task_(added|split|dispatched|completed|failed|triaged|status)$/

function project(doc, log, saved, enrolled) {
  const replay = events => JSON.parse(JSON.stringify(projectState(events)))
  const { tasks } = replay(log)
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
  return readPanelWork(paths, project)
}
