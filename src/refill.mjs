import { owedReviews, validateOutcome } from './outcome.mjs'
import { openActions } from './rituals.mjs'

/**
 * Where the next stories could come from when the queue is empty (TM-146).
 *
 * Only repeats gaps somebody already recorded, each with its source. It writes
 * no story: deciding what is worth doing, and its contract, is planning work.
 * The inputs are local. An empty result says nothing about follow-ups in
 * external issues, review comments or the current operational queue.
 */
export function refillCandidates({ stories, rituals = [] }) {
  if (!Array.isArray(stories)) throw new Error('stories must be an array')
  const { owed, unrecorded } = owedReviews(stories)
  const openFindings = (s) => { const o = s?.execution?.outcome; return s?.status === 'concluida' && validateOutcome(o).ok && o.taskId === s.id ? o.corrected.openFindings : null }
  const done = new Set(stories.filter((s) => s?.status === 'concluida').map((s) => s.id))
  const candidates = [
    ...stories.filter((s) => openFindings(s) > 0).map((s) => ({ kind: 'open_findings', source: s.id, text: s.title ?? null, openFindings: openFindings(s) })),
    ...stories.filter((s) => s?.status === 'bloqueada').map((s) => ({ kind: 'blocked_story', source: s.id, text: s.title ?? null, waitingFor: (s.dependsOn ?? []).filter((id) => !done.has(id)) })),
    ...openActions(rituals, stories).map((a) => ({ kind: 'retro_action', source: `${a.retro} ${a.action}`, text: a.text })),
    ...owed.map((o) => ({ kind: 'owed_review', source: o.taskId, text: o.title, reviewer: o.reviewer }))
  ]
  // Without a valid outcome nobody knows whether a review is owed, so these are only counted.
  return { candidates, unknownReviews: unrecorded.length }
}
