/**
 * First-class TurnMesh Task Types registry (`TM-076`).
 *
 * Gives every task/story explicit semantics for routing, SLA/severity triage,
 * QA workflows, and analytics instead of free-form strings.
 */

export const TASK_TYPES = Object.freeze({
  feature: Object.freeze({ id: 'feature', label: 'Feature', requiresCode: true, defaultPriority: 'P1', defaultCriticality: 'normal' }),
  bug: Object.freeze({ id: 'bug', label: 'Bug', requiresCode: true, defaultPriority: 'P0', defaultCriticality: 'high' }),
  research: Object.freeze({ id: 'research', label: 'Research', requiresCode: false, defaultPriority: 'P2', defaultCriticality: 'normal' }),
  qa_usability: Object.freeze({ id: 'qa_usability', label: 'QA / Usability', requiresCode: false, defaultPriority: 'P1', defaultCriticality: 'high' }),
  synthetic_eval: Object.freeze({ id: 'synthetic_eval', label: 'Synthetic User Eval', requiresCode: false, defaultPriority: 'P1', defaultCriticality: 'high' }),
  refactor: Object.freeze({ id: 'refactor', label: 'Refactor', requiresCode: true, defaultPriority: 'P2', defaultCriticality: 'normal' }),
  docs: Object.freeze({ id: 'docs', label: 'Docs', requiresCode: false, defaultPriority: 'P2', defaultCriticality: 'low' }),
  ops: Object.freeze({ id: 'ops', label: 'Ops / Release', requiresCode: true, defaultPriority: 'P1', defaultCriticality: 'high' }),
  rca: Object.freeze({ id: 'rca', label: 'RCA', requiresCode: false, defaultPriority: 'P0', defaultCriticality: 'high' }),
  retro: Object.freeze({ id: 'retro', label: 'Retro', requiresCode: false, defaultPriority: 'P2', defaultCriticality: 'normal' }),
  meta_research: Object.freeze({ id: 'meta_research', label: 'Meta Research', requiresCode: false, defaultPriority: 'P1', defaultCriticality: 'normal', scope: 'cross-project', crossProject: true })
})

export function isValidTaskType(type) {
  return typeof type === 'string' && Object.hasOwn(TASK_TYPES, type)
}

export function getTaskTypeMeta(type) {
  return isValidTaskType(type) ? TASK_TYPES[type] : TASK_TYPES.feature
}

export function listTaskTypes() {
  return Object.values(TASK_TYPES)
}

/**
 * Returns true when a task/pointer is a cross-project meta-task (e.g. horizon
 * research, roadmap evolution, cross-repo architecture audits). Meta-tasks live
 * outside individual project roadmaps but must still appear in the live Mesh UI.
 */
export function isCrossProjectTask(task = {}) {
  return Boolean(
    task.scope === 'cross-project' ||
    task.crossProject === true ||
    task.project === 'meta' ||
    task.project === 'cross-project' ||
    TASK_TYPES[task.taskType]?.crossProject === true
  )
}

/**
 * Builds a normalized cross-project meta-task record for live Mesh tracking
 * (`pointers.json` / `events.ndjson`) without cluttering a single project roadmap.
 */
export function createMetaTask({ id, title, harness, targetProjects = [], status = 'em_curso', now = new Date().toISOString(), notes = '' }) {
  if (!id || !title || !harness) {
    throw new Error('createMetaTask requires id, title, and harness')
  }
  return {
    id,
    title,
    harness,
    project: 'meta',
    scope: 'cross-project',
    crossProject: true,
    taskType: 'meta_research',
    targetProjects: Array.isArray(targetProjects) ? targetProjects : [],
    status,
    updatedAt: now,
    notes
  }
}
