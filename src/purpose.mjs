import { createHash } from 'node:crypto'

const text = s => typeof s === 'string' && s.trim() !== ''
const clean = s => text(s) && s.trim() === s
const result = (verdict, next) => ({ verdict, next, authorized: false, effects: [] })

// Consistency check for plain JSON from trusted participants. This is not a signature.
export function purposeBinding(doc, subject, { idea, critique, owner, decision, decidedAt }) {
  return createHash('sha256').update(JSON.stringify(['purpose.v1', doc, subject, idea, critique, owner, decision, decidedAt])).digest('hex')
}

function linkedGoal(program, goal) {
  if (!Array.isArray(program.goals)) return false
  const nodes = new Map(program.goals.map(g => [g.id, g]))
  if (nodes.size !== program.goals.length) return false
  const seen = new Set()
  function visit(id) {
    const node = nodes.get(id)
    if (!node || !text(node.proof) || seen.has(id)) return false
    seen.add(id)
    return id === goal || (node.all ?? node.any ?? []).some(visit)
  }
  return visit(program.root)
}

export function reviewPurpose(doc, subject, record, now = Date.now()) {
  const { idea: i, critique: c, decision, owner, decidedAt, binding } = record ?? {}
  const refresh = next => result('refresh', next)
  const negotiate = next => result('negotiate', next)
  if (!subject || !i || !c || ![i.project, i.goal, i.author, c.reviewer].every(clean))
    return refresh('request-review')
  const projects = doc.projects?.filter(p => p.id === i.project) ?? []
  const program = projects.length === 1 && projects[0].program
  if (program?.purposeReview !== 1 || !linkedGoal(program, i.goal)) return refresh('check-goal')
  if (purposeBinding(doc, subject, record) !== binding) return refresh('review-revision')
  if (![i.observedAt, decidedAt, now, i.expiresAt].every(Number.isSafeInteger) ||
      i.observedAt < 0 || i.observedAt > decidedAt || decidedAt > now || now >= i.expiresAt)
    return refresh('check-evidence')
  if (decision === 'decline') return result('declined', 'keep-current')
  if (![i.beneficiary, i.benefit, i.proof, i.evidence, i.revisit].every(text))
    return refresh('show-contribution')
  if (!['local', 'project', 'product'].includes(i.scope) ||
      !['preference', 'retrospective', 'observation', 'study', 'mandate'].includes(i.origin) ||
      !['pause', 'capability', 'change', 'exclude-brand'].includes(i.effect)) return refresh('classify-change')
  if (i.scope !== 'local' && (['preference', 'retrospective'].includes(i.origin) ||
      ['pause', 'exclude-brand'].includes(i.effect))) return negotiate('keep-local')
  if (i.effect === 'capability' && (i.origin !== 'observation' ||
      ![i.operation, i.adapter, i.fallback].every(text))) return negotiate('test-operation')
  if (i.author === c.reviewer || ![c.objection, c.alternative, c.reason].every(text))
    return refresh('request-review')
  if (c.progress !== true || decision !== 'accept' || !clean(owner)) return negotiate('review-revision')
  return result('aligned', 'check-admission')
}

// One explicit opt-in per project. A missing review on a managed change holds the whole batch.
export function requirePurpose(doc, subject, workspace, record, now) {
  const managed = doc.projects?.filter(p => p.program?.purposeReview !== undefined) ?? []
  if (!managed.length) return
  const target = doc.workstreams.find(w => w.id === workspace)?.project
  if (target && doc.projects.some(p => p.id === target && p.program?.purposeReview === undefined)) return
  if (!target || !managed.some(p => p.id === target) || record?.idea?.project !== target)
    throw new RangeError('Purpose review required for the target project')
  const check = reviewPurpose(doc, subject, record, Date.parse(now))
  if (record.idea.scope === 'local') throw new RangeError('Purpose review held: keep-local')
  if (check.verdict !== 'aligned') throw new RangeError('Purpose review held: ' + check.next)
}
