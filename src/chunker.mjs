import { effortFits } from './budget.mjs'

/**
 * Splits oversized tasks (effort L or M) into smaller bounded subtasks
 * so work fits inside the tightest available harness budget without stalling.
 */
export function splitTask(task, targetEffort = 'S') {
  const parts = Array.isArray(task.subtasks) && task.subtasks.length >= 2
    ? task.subtasks
    : [
        { suffix: 'spec', label: 'Spec & contract', kind: task.kind || 'spec', effort: targetEffort },
        { suffix: 'impl', label: 'Implementation chunk', kind: task.kind || 'code', effort: targetEffort },
        { suffix: 'verify', label: 'Verify & tests', kind: 'review', effort: 'S' }
      ]

  const chunks = []
  let prevId = null
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]
    const id = `${task.id}--${part.suffix || i + 1}`
    const dependsOn = part.dependsOn ?? (i === 0 ? [...(task.dependsOn || [])] : [prevId])
    chunks.push({
      id,
      title: `${task.title} [${part.label || part.suffix || i + 1}]`,
      kind: part.kind || task.kind,
      harness: part.harness || task.harness || null,
      effort: part.effort || targetEffort,
      dependsOn,
      prompt: part.prompt || `${task.prompt || task.title} (chunk ${i + 1}/${parts.length}: ${part.label || part.suffix || i + 1})`
    })
    prevId = id
  }
  return chunks
}

export function planAdaptiveChunks(tasks, budgetsByHarness, { allowSplit = true } = {}) {
  if (!allowSplit) return []
  const availablePolicies = Object.values(budgetsByHarness)
    .map((b) => b.chunkPolicy)
    .filter((p) => p && p !== 'none')
  if (!availablePolicies.length) return []

  const events = []
  for (const task of tasks) {
    if (task.status !== 'pronta') continue
    if (task.parentId) continue // do not recursively split already-split chunks
    const fitsAny = availablePolicies.some((p) => effortFits(task.effort || 'M', p))
    if (fitsAny) continue
    const targetEffort = availablePolicies.includes('M') ? 'M' : 'S'
    events.push({
      type: 'task_split',
      parentId: task.id,
      chunks: splitTask(task, targetEffort)
    })
  }
  return events
}
