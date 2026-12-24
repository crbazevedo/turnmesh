/**
 * User Story Archetypes & Adjustable Treatment Playbooks (`TM-093`).
 *
 * Classifies a story/request (e.g. `architecture_refactor`, `bug_fix`,
 * `new_feature`, `breaking_change`, `performance_or_sre`, `docs_or_research`)
 * and prescribes an *adjustable* starting plan: recommended semver bump,
 * required test layers, specialist experts, review gate, and execution stages.
 */

export const STORY_ARCHETYPES = Object.freeze({
  architecture_refactor: Object.freeze({
    id: 'architecture_refactor',
    label: 'Architecture / Approach Refactor',
    semverBump: 'minor',
    requiresIndependentReview: true,
    tests: Object.freeze(['unit', 'parity', 'integration', 'regression', 'rollback_check']),
    experts: Object.freeze(['expert_ddd_modeling', 'expert_distributed_systems', 'expert_observability']),
    planStages: Object.freeze(['spec_and_invariants', 'declarative_layer', 'dual_run_parity', 'cutover_and_docs', 'retro']),
    keywords: Object.freeze(['refactor', 'architecture', 'approach', 'migration', 'layered', 'control-plane', 'decouple', 'fsm', 'redesign'])
  }),
  breaking_change: Object.freeze({
    id: 'breaking_change',
    label: 'Breaking Contract Change',
    semverBump: 'major',
    requiresIndependentReview: true,
    tests: Object.freeze(['contract', 'migration', 'parity', 'rollback_check', 'e2e']),
    experts: Object.freeze(['expert_ddd_modeling', 'expert_distributed_systems', 'expert_security']),
    planStages: Object.freeze(['deprecation_notice', 'migration_guide', 'contract_update', 'verify_cutover', 'release_notes']),
    keywords: Object.freeze(['breaking', 'major', 'deprecate', 'remove-api', 'incompatible', 'v2'])
  }),
  bug_fix: Object.freeze({
    id: 'bug_fix',
    label: 'Bug Fix',
    semverBump: 'patch',
    requiresIndependentReview: false,
    tests: Object.freeze(['repro_before_fix', 'unit', 'regression']),
    experts: Object.freeze(['expert_observability']),
    planStages: Object.freeze(['reproduce', 'rca', 'minimal_fix', 'regression_test', 'verify']),
    keywords: Object.freeze(['bug', 'fix', 'regression', 'crash', 'broken', 'error', 'failure', 'incident'])
  }),
  new_feature: Object.freeze({
    id: 'new_feature',
    label: 'New Feature',
    semverBump: 'minor',
    requiresIndependentReview: true,
    tests: Object.freeze(['unit', 'integration', 'qa_usability']),
    experts: Object.freeze(['expert_ddd_modeling', 'expert_qa_playwright']),
    planStages: Object.freeze(['spec', 'implement', 'verify_and_qa', 'docs', 'ship']),
    keywords: Object.freeze(['feature', 'add', 'new', 'support', 'dashboard', 'settings', 'analytics', 'wizard'])
  }),
  performance_or_sre: Object.freeze({
    id: 'performance_or_sre',
    label: 'Performance / SRE Hardening',
    semverBump: 'patch',
    requiresIndependentReview: true,
    tests: Object.freeze(['benchmark_before_after', 'load_test', 'regression']),
    experts: Object.freeze(['expert_sre_performance', 'expert_observability']),
    planStages: Object.freeze(['baseline_profile', 'optimize', 'benchmark_verify', 'slo_guard', 'rollout']),
    keywords: Object.freeze(['perf', 'performance', 'latency', 'slow', 'slo', 'memory', 'scale', 'throughput', 'benchmark'])
  }),
  docs_or_research: Object.freeze({
    id: 'docs_or_research',
    label: 'Docs / Research Spike',
    semverBump: 'none',
    requiresIndependentReview: false,
    tests: Object.freeze(['link_and_secret_scan', 'schema_validate']),
    experts: Object.freeze([]),
    planStages: Object.freeze(['gather_sources', 'synthesize', 'review_accuracy', 'publish_artifact']),
    keywords: Object.freeze(['docs', 'readme', 'tutorial', 'research', 'spike', 'audit', 'rfc', 'proposal'])
  })
})

// The two guesses below stay narrow on purpose. A title nobody recognizes gets the default
// type, which asks for an independent review, and a bug guessed from another word form keeps it.
// "Non-breaking" counts only when no other negation is left in the story. "Export bugs to CSV" reads as a bug: a known cost.
const NOT_BREAKING = /\bnon-?breaking\b|(?:\b(?:no|not)|n['’]t)(?: (?:a|an|any))? (?:breaking|(?:backwards?[- ])?incompatible) changes?\b/g
const NEGATION = /\b(?:no|not|never|cannot|without|hardly|impossible)\b|n['’]t\b/
const BUG_WORDS = /\b(?:bugs|fixes|crashes|crashing)\b/

export function classifyStoryArchetype(story = {}) {
  const explicit = [story.archetype, story.taskType]
    .map((v) => String(v || '').trim().toLowerCase())
    .find((v) => Object.hasOwn(STORY_ARCHETYPES, v))
  if (explicit) {
    return { archetype: STORY_ARCHETYPES[explicit], confidence: 1, matchedKeywords: ['explicit'] }
  }
  const fields = [story.title, story.description, ...(Array.isArray(story.tags) ? story.tags : [])]
    .filter(Boolean)
    .map((field) => String(field).toLowerCase())
  // Each field on its own, so "...answer to no" and "Breaking change..." do not join up.
  const reassured = fields.map((field) => field.replace(NOT_BREAKING, ' ')).join(' ')
  const text = NEGATION.test(reassured) ? fields.join(' ') : reassured

  // Breaking contract precedence (Grok + Claude review fix): never let feature words outvote incompatible changes
  const strongBreaking = ['breaking', 'incompatible', 'remove-api', 'remove api'].filter((kw) =>
    new RegExp(`\\b${kw.replace(/[- ]/g, '[- ]')}\\b`).test(text)
  )
  if (strongBreaking.length > 0) {
    return { archetype: STORY_ARCHETYPES.breaking_change, confidence: 0.9, matchedKeywords: strongBreaking }
  }

  let best = STORY_ARCHETYPES.new_feature
  let bestScore = 0
  let bestMatches = []

  for (const arch of Object.values(STORY_ARCHETYPES)) {
    const matches = arch.keywords.filter((kw) => new RegExp(`\\b${kw.replace(/[-]/g, '[- ]')}\\b`).test(text))
    if (matches.length > bestScore) {
      bestScore = matches.length
      best = arch
      bestMatches = matches
    }
  }

  const bugWord = bestScore === 0 && BUG_WORDS.exec(text)
  if (bugWord) return { archetype: STORY_ARCHETYPES.bug_fix, confidence: 0.5, matchedKeywords: [bugWord[0]] }

  return {
    archetype: best,
    confidence: bestScore === 0 ? 0.3 : Math.min(0.95, 0.45 + bestScore * 0.2),
    matchedKeywords: bestMatches
  }
}

/**
 * Produces an adjustable execution playbook for a story.
 * Callers can override any field (`semverBump`, `tests`, `experts`, `planStages`,
 * `requiresIndependentReview`) — prescriptions are starting points, never stone.
 * Internal refactors (`publicContract: false`) default to `patch` instead of `minor`.
 */
export function prescribeStoryPlan(story = {}, overrides = {}) {
  const safeOverrides = overrides && typeof overrides === 'object' ? overrides : {}
  const { archetype, confidence, matchedKeywords } = classifyStoryArchetype(story)
  const defaultBump = archetype.id === 'architecture_refactor' && story.publicContract === false
    ? 'patch'
    : archetype.semverBump

  const applied = []
  const semverBump = typeof safeOverrides.semverBump === 'string' ? (applied.push('semverBump'), safeOverrides.semverBump) : defaultBump
  const requiresIndependentReview = typeof safeOverrides.requiresIndependentReview === 'boolean'
    ? (applied.push('requiresIndependentReview'), safeOverrides.requiresIndependentReview)
    : archetype.requiresIndependentReview || confidence <= 0.5
  const tests = Array.isArray(safeOverrides.tests) ? (applied.push('tests'), [...safeOverrides.tests]) : [...archetype.tests]
  const experts = Array.isArray(safeOverrides.experts) ? (applied.push('experts'), [...safeOverrides.experts]) : [...archetype.experts]
  const planStages = Array.isArray(safeOverrides.planStages) ? (applied.push('planStages'), [...safeOverrides.planStages]) : [...archetype.planStages]

  return {
    storyId: story.id || null,
    archetypeId: archetype.id,
    label: archetype.label,
    confidence,
    matchedKeywords,
    semverBump,
    requiresIndependentReview,
    tests,
    experts,
    planStages,
    customized: applied.length > 0,
    appliedOverrides: applied
  }
}
