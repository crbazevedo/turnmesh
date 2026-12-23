import { computeExecutionWaves, renderBacklogMarkdown, validateRoadmap } from './roadmap.mjs'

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
export function applyDecompositionToRoadmap(doc, epic, childStories = [], { now = new Date().toISOString() } = {}) {
  const baseCheck = validateRoadmap(doc)
  if (!baseCheck.ok) {
    throw new RangeError(`Base roadmap invalid: ${baseCheck.errors.join('; ')}`)
  }
  const existingIds = new Set(doc.stories.map((s) => s.id))
  const decCheck = validateDecomposition(epic, childStories, { existingIds })
  if (!decCheck.ok) {
    throw new RangeError(`Invalid decomposition: ${decCheck.errors.join('; ')}`)
  }

  const normalized = childStories.map((s) => {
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
