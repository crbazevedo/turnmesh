import { owedReviews } from './outcome.mjs'
import { openActions } from './rituals.mjs'

/**
 * Where the next stories could come from when the queue is empty (TM-146).
 *
 * Only repeats gaps somebody already recorded, each with its source. It writes
 * no story: deciding what is worth doing, and its contract, is planning work.
 */
export function refillCandidates({ stories, rituals = [] }) {
  if (!Array.isArray(stories)) throw new Error('stories must be an array')
  const { owed, unrecorded } = owedReviews(stories)
  const done = new Set(stories.filter((s) => s?.status === 'concluida').map((s) => s.id))
  const candidates = [
    ...owed.filter((o) => o.openFindings > 0).map((o) => ({ kind: 'open_findings', source: o.taskId, text: o.title, openFindings: o.openFindings })),
    ...stories.filter((s) => s?.status === 'bloqueada').map((s) => ({ kind: 'blocked_story', source: s.id, text: s.title ?? null, waitingFor: (s.dependsOn ?? []).filter((id) => !done.has(id)) })),
    ...openActions(rituals, stories).map((a) => ({ kind: 'retro_action', source: `${a.retro} ${a.action}`, text: a.text })),
    ...owed.filter((o) => o.openFindings === 0).map((o) => ({ kind: 'owed_review', source: o.taskId, text: o.title, reviewer: o.reviewer }))
  ]
  // Without a valid outcome nobody knows whether a review is owed, so these are only counted.
  return { candidates, unknownReviews: unrecorded.length }
}
