import { requirePurpose } from './purpose.mjs'
import { admitTask } from './contract.mjs'
import { computeExecutionWaves, renderBacklogMarkdown, validateRoadmap } from './roadmap.mjs'
import { planSlots } from './slots.mjs'

/**
 * Validates and prepares a semantic decomposition of a complex feature/epic
 * into smaller, parallelizable user stories (`S`/`M`) with explicit workstreams,
 * dependencies, and topological execution waves.
 */
export function validateDecomposition(epic, childStories = [], { existingIds = new Set() } = {}) {
  const errors = []
  if (!epic?.id || !epic?.title) errors.push('epic must have id and title')
  if (!Array.isArray(childStories) || childStories.length < 2) {
    errors.push('decomposition must produce at least 2 child user stories')
    return { ok: false, errors }
  }

  const seen = new Set()
  for (const s of childStories) {
    if (!s?.id || typeof s.id !== 'string') {
      errors.push('each child story must have a valid string id')
      continue
    }
    if (seen.has(s.id) || existingIds.has(s.id)) {
      errors.push(`duplicate child story id: ${s.id}`)
    }
    seen.add(s.id)
    if (!s.title || typeof s.title !== 'string') {
      errors.push(`child story ${s.id} missing valid title`)
    }
    if (s.effort === 'L' && !s.allowLarge) {
      errors.push(`child story ${s.id} is still effort L — decompose further or set allowLarge: true`)
    }
    if (!s.workstreamId || !s.milestoneId) {
      errors.push(`child story ${s.id} must specify workstreamId and milestoneId`)
    }
  }

  for (const s of childStories) {
    for (const d of Array.isArray(s.dependsOn) ? s.dependsOn : []) {
      if (d === s.id) errors.push(`child story ${s.id} cannot depend on itself`)
      else if (!seen.has(d) && !existingIds.has(d)) {
        errors.push(`child story ${s.id} depends on unknown story ${d}`)
      }
    }
  }

  return { ok: errors.length === 0, errors }
}

/**
 * Atomically propagates a refined epic decomposition into `roadmap.json`,
 * validates the resulting DAG, computes topological execution waves, and
 * returns the updated derived `BACKLOG.md`.
 */
export function applyDecompositionToRoadmap(doc, epic, childStories = [], { purposes, now = new Date().toISOString() } = {}) {
  const baseCheck = validateRoadmap(doc)
  if (!baseCheck.ok) {
    throw new RangeError(`Base roadmap invalid: ${baseCheck.errors.join('; ')}`)
  }
  const existingIds = new Set(doc.stories.map((s) => s.id))
  const decCheck = validateDecomposition(epic, childStories, { existingIds })
  if (!decCheck.ok) {
    throw new RangeError(`Invalid decomposition: ${decCheck.errors.join('; ')}`)
  }

  const normalized = childStories.map((s, index) => {
    requirePurpose(doc, { epic, child: s }, s.workstreamId, purposes?.[index], now)
    const { allowLarge: _ignored, ...rest } = s
    return {
      kind: 'code',
      effort: 'S',
      priority: epic.priority || 'P1',
      criticality: epic.criticality || 'normal',
      status: 'pronta',
      dependsOn: [],
      evidence: '',
      ...rest,
      parentId: epic.id
    }
  })

  const nextDoc = {
    ...doc,
    updatedAt: now,
    stories: [...doc.stories, ...normalized]
  }
  const nextCheck = validateRoadmap(nextDoc)
  if (!nextCheck.ok) {
    throw new RangeError(`Resulting roadmap invalid: ${nextCheck.errors.join('; ')}`)
  }

  const waves = computeExecutionWaves(nextDoc)
  const childIds = new Set(normalized.map((s) => s.id))
  const childWaveIndices = new Set()
  for (let i = 0; i < waves.waves.length; i++) {
    if (waves.waves[i].some((n) => childIds.has(n.id))) childWaveIndices.add(i)
  }

  return {
    doc: nextDoc,
    markdown: renderBacklogMarkdown(nextDoc),
    waves,
    summary: {
      epicId: epic.id,
      addedCount: normalized.length,
      addedIds: normalized.map((s) => s.id),
      parallelWavesSpanned: childWaveIndices.size,
      workstreamsTouched: [...new Set(normalized.map((s) => s.workstreamId))]
    }
  }
}

const isId = (v) => typeof v === 'string' && v.trim() !== ''
const contractOf = (p) => ({ ...p.contract, taskId: p.id, project: p.project ?? p.contract?.project })

/**
 * Dependency check for the parts of one task (TM-218). The caller writes the
 * parts; this checks them and says which can run at once.
 *
 * Part: { id, dependsOn?: [id], contract: { doneCriteria, writeScope, size }, project?, kind?, effort? }
 * `done` lists finished ids; a part may also depend on one of those from outside the task.
 *
 * `waves` groups parts that can run at once. `sameFiles` lists pairs that do not
 * depend on each other but write the same paths, so never run together.
 */
export function checkParts(parts, { done = [], limits = {} } = {}) {
  const fail = (errors) => ({ ok: false, errors, waves: [], sameFiles: [] })
  if (!Array.isArray(parts) || parts.length === 0) return fail(['parts must be a non-empty array'])
  if (!Array.isArray(done)) return fail(['done must be an array of ids'])
  if (parts.some((p) => !isId(p?.id))) return fail(['each part needs a string id'])

  const errors = []
  const byId = new Map()
  for (const p of parts) {
    if (byId.has(p.id)) errors.push(`duplicate part id: ${p.id}`)
    byId.set(p.id, p)
  }
  const finished = new Set(done)
  for (const p of parts) {
    if (p.dependsOn !== undefined && !Array.isArray(p.dependsOn)) errors.push(`part ${p.id}: dependsOn must be an array`)
    else for (const d of p.dependsOn ?? []) {
      if (d === p.id) errors.push(`part ${p.id} cannot depend on itself`)
      else if (!byId.has(d) && !finished.has(d)) errors.push(`part ${p.id} depends on unknown part ${d}`)
    }
    // A finished part was admitted when it started; it is not judged again.
    if (finished.has(p.id)) continue
    const verdict = admitTask(contractOf(p), { limits })
    if (verdict.action !== 'admit') errors.push(`part ${p.id} must be ${verdict.action === 'split' ? 'split' : 'clarified'}: ${verdict.reasons.join('; ')}`)
  }
  if (errors.length) return fail(errors)

  // Every size limit is lifted: only the overlap between two parts is asked here.
  const open = { files: Number.MAX_SAFE_INTEGER, lines: Number.MAX_SAFE_INTEGER }
  const clash = (a, b) => !finished.has(a.id) && !finished.has(b.id) &&
    admitTask(contractOf(a), { active: [contractOf(b)], limits: open }).action === 'wait'
  const depsOf = (p) => (p.dependsOn ?? []).filter((d) => byId.has(d))

  const level = new Map()
  const before = new Map() // id -> every part it depends on, directly or not
  const waves = []
  let left = [...parts]
  while (left.length) {
    const p = left.find((x) => depsOf(x).every((d) => level.has(d)))
    if (!p) return fail([`dependency cycle among parts: ${left.map((x) => x.id).join(', ')}`])
    left = left.filter((x) => x !== p)
    before.set(p.id, new Set(depsOf(p).flatMap((d) => [d, ...before.get(d)])))
    let w = Math.max(0, ...depsOf(p).map((d) => level.get(d) + 1))
    while (waves[w]?.some((id) => clash(p, byId.get(id)))) w += 1
    level.set(p.id, w)
    ;(waves[w] ??= []).push(p.id)
  }

  const sameFiles = parts.flatMap((a, i) => parts.slice(i + 1)
    .filter((b) => !before.get(a.id).has(b.id) && !before.get(b.id).has(a.id) && clash(a, b))
    .map((b) => [a.id, b.id]))
  return { ok: true, errors: [], waves, sameFiles }
}

/**
 * Which parts to start now, and on which harness. Call it again each time a part
 * finishes: a part waits for its own dependencies, never for a whole wave.
 *
 * `active` lists all running work as { id, harness }, parts of this task or not.
 * `harnesses`, `maxActive`, `limits` and `now` are those of planSlots. A part
 * that is in neither `done` nor `active` is offered, also after a failure.
 */
export function planParts({ parts, done = [], active = [], harnesses = {}, maxActive, limits, now } = {}) {
  const stop = (errors) => ({ ok: false, errors, waves: [], sameFiles: [], assignments: [], held: [], idle: [], waiting: [], complete: false })
  const check = checkParts(parts, { done, limits })
  if (!check.ok) return stop(check.errors)
  if (!Array.isArray(active)) return stop(['active must be an array'])

  const finished = new Set(done)
  const byId = new Map(parts.map((p) => [p.id, p]))
  const running = active.filter((t) => !finished.has(t?.id))
  const unplaced = running.filter((t) => byId.has(t?.id) && !isId(t.harness))
  if (unplaced.length) return stop(unplaced.map((t) => `active part ${t.id} must name its harness`))

  const busy = new Set(running.map((t) => t?.id))
  const pending = parts.filter((p) => !finished.has(p.id) && !busy.has(p.id))
  const unmet = (p) => (p.dependsOn ?? []).filter((d) => !finished.has(d))
  const plan = planSlots({
    ready: pending.filter((p) => unmet(p).length === 0),
    active: running.map((t) => byId.has(t?.id) ? { ...byId.get(t.id), harness: t.harness } : t),
    harnesses, maxActive, limits, now
  })
  return {
    ...check,
    assignments: plan.assignments,
    held: plan.held,
    idle: plan.idle,
    waiting: pending.filter((p) => unmet(p).length).map((p) => ({ id: p.id, on: unmet(p) })),
    complete: parts.every((p) => finished.has(p.id))
  }
}
