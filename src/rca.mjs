import { readFileSync } from 'node:fs'
import { writeJsonAtomic } from './atomic.mjs'

/**
 * Self-awareness map of TurnMesh's own architecture:
 * components, data I/O dependencies, archetype, and source paths.
 */
export const TOPOLOGY = {
  'atomic': { archetype: 'event-store', file: 'src/atomic.mjs', reads: ['json'], writes: ['json.tmp -> json'] },
  'events': { archetype: 'event-store', file: 'src/events.mjs', reads: ['events.jsonl'], writes: ['events.jsonl'], dependsOn: ['atomic'] },
  'budget': { archetype: 'budget-meter', file: 'src/budget.mjs', reads: ['samples', 'limits', 'availability'], writes: ['budget-report'] },
  'chunker': { archetype: 'control-plane', file: 'src/chunker.mjs', reads: ['tasks', 'budgets'], writes: ['task_split events'], dependsOn: ['budget'] },
  'triage': { archetype: 'control-plane', file: 'src/triage.mjs', reads: ['tasks', 'transcripts'], writes: ['task_triaged events'] },
  'router': { archetype: 'control-plane', file: 'src/router.mjs', reads: ['budgets', 'stats', 'capacities'], writes: ['harness choice'], dependsOn: ['budget'] },
  'scheduler': { archetype: 'control-plane', file: 'src/scheduler.mjs', reads: ['projected state', 'budgets'], writes: ['domain events'], dependsOn: ['triage', 'chunker', 'router'] },
  'adapters': { archetype: 'cli-adapter', file: 'src/adapters.mjs', reads: ['binaryPaths', 'env'], writes: ['stdout/stderr/exitCode'] },
  'worktree': { archetype: 'worktree-git', file: 'src/worktree.mjs', reads: ['git HEAD'], writes: ['git worktree/branch'] },
  'runner': { archetype: 'control-plane', file: 'src/runner.mjs', reads: ['events.jsonl', 'config'], writes: ['events.jsonl', 'snapshot.json'], dependsOn: ['events', 'scheduler', 'worktree', 'adapters'] },
  'eval': { archetype: 'budget-meter', file: 'src/eval.mjs', reads: ['events.jsonl'], writes: ['scorecard'], dependsOn: ['events'] },
  'rca': { archetype: 'control-plane', file: 'src/rca.mjs', reads: ['kb/failure-modes.json', 'symptom'], writes: ['rca-report', 'kb/failure-modes.json'], dependsOn: ['atomic'] }
}

/** Reads the catalog. A missing file is a new, empty one; a damaged file is an error, so nobody writes over it or takes it for empty. */
export function loadKb(kbPath) {
  let text
  try { text = readFileSync(kbPath, 'utf8') } catch (err) {
    if (err.code === 'ENOENT') return { version: 1, updatedAt: new Date().toISOString(), modes: [] }
    throw err
  }
  let kb = null
  try { kb = JSON.parse(text) } catch { /* reported below */ }
  if (!Array.isArray(kb?.modes)) throw new Error(`the failure-mode catalog is damaged and was left as it is: ${kbPath}`)
  return kb
}

export function diagnoseSymptom({ symptom = '', archetype = null, kbPath = null, kb = null } = {}) {
  const store = kb ?? (kbPath ? loadKb(kbPath) : { modes: [] })
  const text = String(symptom || '')
  const matched = []

  for (const mode of store.modes || []) {
    if (archetype && mode.archetype !== archetype) continue
    if (!mode.pattern) continue
    let re
    try { re = new RegExp(mode.pattern, 'i') } catch { continue }
    if (re.test(text)) matched.push(mode)
  }

  const components = Object.entries(TOPOLOGY)
    .filter(([, meta]) => !archetype || meta.archetype === archetype)
    .map(([name, meta]) => ({ name, ...meta }))

  return {
    at: new Date().toISOString(),
    symptom: text,
    archetypeFilter: archetype || null,
    matchedModes: matched.map((m) => ({
      id: m.id,
      archetype: m.archetype,
      title: m.title,
      rootCause: m.rootCause,
      checks: m.checks,
      remediation: m.remediation,
      autoRecover: m.autoRecover
    })),
    affectedComponents: matched.length
      ? Object.entries(TOPOLOGY)
          .filter(([, meta]) => matched.some((m) => m.archetype === meta.archetype))
          .map(([name, meta]) => ({ name, ...meta }))
      : components,
    method: matched.length ? 'kb_match' : 'first_principles_rca',
    nextStep: matched.length
      ? matched[0].remediation
      : 'Collect minimal trace (events.jsonl replay + adapter stderr + worktree list), isolate invariant, fix, and register new failure mode via kb-add.'
  }
}

export function addFailureMode(kbPath, entry) {
  if (!entry?.id || !entry.archetype || !entry.pattern || !entry.title || !entry.remediation) {
    throw new Error('Required fields: id, archetype, pattern, title, remediation')
  }
  try { new RegExp(entry.pattern, 'i') } catch (err) { throw new Error(`pattern would never match anything: ${err.message}`) }
  const kb = loadKb(kbPath)
  const idx = kb.modes.findIndex((m) => m?.id === entry.id)
  // An update keeps what the entry does not mention.
  const record = { checks: [], autoRecover: false, hits: 0, ...kb.modes[idx], ...entry }
  if (idx !== -1) kb.modes[idx] = record
  else kb.modes.push(record)
  kb.updatedAt = new Date().toISOString()
  writeJsonAtomic(kbPath, kb)
  return record
}
