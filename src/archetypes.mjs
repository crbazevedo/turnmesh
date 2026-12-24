/**
 * First-class Agent Archetypes, Specialist Experts & Matchmaking Engine (`TM-082`, `TM-083`).
 *
 * Role archetypes cover end-to-end product & engineering disciplines.
 * Deep specialist experts attach cross-cutting architectural/methodology rigor
 * (Event Sourcing, Event-Driven Architectures, DDD, Distributed Systems, etc.).
 */

export const AGENT_ARCHETYPES = Object.freeze([
  {
    id: 'frontend_engineer',
    label: 'Frontend Engineer',
    category: 'role',
    skills: ['turnmesh', 'turnmesh-qa'],
    tools: ['playwright', 'node', 'browser'],
    tags: ['frontend', 'ui', 'html', 'css', 'canvas', 'dom', 'browser', 'timeline', 'panel', 'settings', 'analytics'],
    promptFocus: 'Build responsive, accessible, zero-bloat UI components with crisp state updates and deterministic DOM verification.'
  },
  {
    id: 'ui_designer',
    label: 'UI Designer',
    category: 'role',
    skills: ['turnmesh'],
    tools: ['browser', 'image-generator'],
    tags: ['ui', 'design', 'visual', 'layout', 'typography', 'color', 'animation', 'theme', 'dark', 'mesh', 'cinematic'],
    promptFocus: 'Design high-signal visual hierarchies with restrained palettes, subtle motion, and zero visual clutter.'
  },
  {
    id: 'ux_researcher',
    label: 'UX Researcher',
    category: 'role',
    skills: ['turnmesh', 'turnmesh-qa'],
    tools: ['browser', 'search_web'],
    tags: ['ux', 'journey', 'usability', 'persona', 'synthetic', 'interview', 'heuristic', 'research', 'workflow'],
    promptFocus: 'Map end-to-end user journeys, friction points, and measurable usability acceptance criteria using synthetic personas.'
  },
  {
    id: 'product_designer',
    label: 'Product Designer',
    category: 'role',
    skills: ['turnmesh', 'turnmesh-decompose'],
    tools: ['browser', 'read_file'],
    tags: ['product', 'roadmap', 'prioritization', 'onboarding', 'settings', 'ux', 'spec', 'scope', 'milestone'],
    promptFocus: 'Translate north-star outcomes into crisp product flows, progressive disclosure, and well-scoped milestones.'
  },
  {
    id: 'product_manager',
    label: 'Product Manager',
    category: 'role',
    skills: ['turnmesh', 'turnmesh-decompose'],
    tools: ['search_web', 'read_file'],
    tags: ['pm', 'vision', 'strategy', 'opportunity', 'alternative', 'hypothesis', 'north-star', 'stakeholder', 'prioritize', 'digest'],
    promptFocus: 'Sharpen research prompts, frame tradeoffs and alternatives, prioritize by impact/effort, and write concise stakeholder digests.'
  },
  {
    id: 'product_owner',
    label: 'Product Owner',
    category: 'role',
    skills: ['turnmesh-decompose', 'turnmesh-qa'],
    tools: ['read_file'],
    tags: ['po', 'story', 'user-story', 'breakdown', 'acceptance', 'criteria', 'backlog', 'refinement', 'sprint', 'retro'],
    promptFocus: 'Break feature requests into independent S/M user stories with clear acceptance criteria, DAG dependencies, and backlog hygiene.'
  },
  {
    id: 'data_engineer',
    label: 'Data Engineer',
    category: 'role',
    skills: ['turnmesh'],
    tools: ['node', 'shell'],
    tags: ['data', 'pipeline', 'etl', 'schema', 'jsonl', 'ndjson', 'telemetry', 'ingestion', 'warehouse', 'airflow', 'sql'],
    promptFocus: 'Design append-only, schema-validated data pipelines with idempotent ingestion, replayability, and lineage.'
  },
  {
    id: 'data_scientist',
    label: 'Data Scientist',
    category: 'role',
    skills: ['turnmesh'],
    tools: ['node', 'shell'],
    tags: ['stats', 'analytics', 'kpi', 'metrics', 'cohort', 'experiment', 'ab-test', 'forecast', 'eta', 'throughput'],
    promptFocus: 'Derive honest statistical KPIs, trend estimates, and confidence intervals; explicitly flag unmeasured data.'
  },
  {
    id: 'ai_engineer',
    label: 'AI Engineer',
    category: 'role',
    skills: ['turnmesh', 'turnmesh-expert-unblock'],
    tools: ['node', 'search_web'],
    tags: ['ai', 'llm', 'agent', 'prompt', 'routing', 'eval', 'voice', 'live', 'recoturn', 'orchestrator', 'multi-harness'],
    promptFocus: 'Architect reliable agent loops, structured prompts, deterministic tool contracts, and replayable eval suites.'
  },
  {
    id: 'ml_engineer',
    label: 'ML Engineer',
    category: 'role',
    skills: ['turnmesh'],
    tools: ['node', 'shell'],
    tags: ['ml', 'model', 'inference', 'latency', 'benchmark', 'sagemaker', 'ranking', 'embedding', 'classifier', 'scoring'],
    promptFocus: 'Optimize model selection, inference cost/latency budgets, offline benchmarks, and reproducible evaluation harnesses.'
  },
  {
    id: 'backend_engineer',
    label: 'Backend Engineer',
    category: 'role',
    skills: ['turnmesh', 'github-cli'],
    tools: ['node', 'shell', 'git'],
    tags: ['backend', 'api', 'server', 'cli', 'protocol', 'websocket', 'state', 'concurrency', 'scheduler', 'staging'],
    promptFocus: 'Deliver minimal, zero-dependency, fault-tolerant APIs and CLI commands with strict validation and tests.'
  }
])

export const CATALOG_VERSION = '1.1.0'

export const SPECIALIST_EXPERTS = Object.freeze([
  {
    id: 'expert_event_sourcing',
    label: 'Event Sourcing Specialist',
    domain: 'architecture',
    skills: ['recoturn-rca', 'trace-debug'],
    tools: ['node', 'read_file'],
    tags: ['event-sourcing', 'events', 'replay', 'fromevents', 'append-only', 'projection', 'hash', 'snapshot', 'jsonl'],
    promptFocus: 'Verify immutable event invariants, strict sequence ordering, deterministic replay, and projection equivalence.'
  },
  {
    id: 'expert_event_driven',
    label: 'Event-Driven Architecture Specialist',
    domain: 'architecture',
    skills: ['trace-debug', 'diagnostico-de-falhas'],
    tools: ['node', 'read_file'],
    tags: ['event-driven', 'reactive', 'webhook', 'sse', 'stream', 'pub-sub', 'backpressure', 'wakeup', 'tick', 'async'],
    promptFocus: 'Audit event ordering, stale callback rejection, idempotency keys, backpressure, and dead-letter recovery.'
  },
  {
    id: 'expert_ddd_modeling',
    label: 'Domain Modeling / DDD Specialist',
    domain: 'modeling',
    skills: ['recoturn-spec', 'turnmesh-decompose'],
    tools: ['read_file'],
    tags: ['ddd', 'schema', 'contract', 'domain', 'aggregate', 'invariant', 'bounded-context', 'taxonomy', 'first-class'],
    promptFocus: 'Separate core domain concepts from transport/UI concerns with explicit first-class contracts and invariants.'
  },
  {
    id: 'expert_distributed_systems',
    label: 'Distributed Systems Specialist',
    domain: 'systems',
    skills: ['diagnostico-de-falhas', 'turnmesh-expert-unblock'],
    tools: ['node', 'shell'],
    tags: ['distributed', 'race', 'nonce', 'idempotency', 'consensus', 'lock', 'failover', 'retry', 'work-stealing', 'parallel'],
    promptFocus: 'Eliminate race conditions, split-brain ownership, ambiguous attribution, and silent fallback failures.'
  },
  {
    id: 'expert_qa_playwright',
    label: 'QA & Usability Automation Specialist',
    domain: 'methodology',
    skills: ['turnmesh-qa'],
    tools: ['playwright', 'browser'],
    tags: ['qa', 'playwright', 'e2e', 'usability', 'staging', 'synthetic', 'regression', 'acceptance', 'bug', 'evidence'],
    promptFocus: 'Author deterministic Playwright-first acceptance scenarios with failure digest deduplication and trace evidence.'
  },
  {
    id: 'expert_security',
    label: 'Security & Secret-Hygiene Specialist',
    domain: 'systems',
    skills: ['turnmesh'],
    tools: ['node', 'shell'],
    tags: ['security', 'secret', 'auth', 'hmac', 'token', 'pii', 'redact', 'sanitize', 'permission', 'sandbox'],
    promptFocus: 'Enforce least privilege, HMAC gating, zero leaked secrets/PII, and strict input validation boundaries.'
  },
  {
    id: 'expert_observability',
    label: 'Observability & RCA Specialist',
    domain: 'methodology',
    skills: ['diagnostico-de-falhas', 'recoturn-rca', 'engine-meta'],
    tools: ['node', 'read_file'],
    tags: ['observability', 'rca', 'telemetry', 'trace', 'metrics', 'watchdog', 'monitoring', 'debug', 'retro', 'log'],
    promptFocus: 'Instrument causal telemetry and root-cause diagnostics so regressions surface immediately without silent drift.'
  },
  {
    id: 'expert_sre_performance',
    label: 'SRE & Performance Specialist',
    domain: 'systems',
    skills: ['diagnostico-de-falhas', 'turnmesh'],
    tools: ['node', 'shell'],
    tags: ['sre', 'slo', 'latency', 'profiling', 'capacity', 'load-test', 'incident', 'rollback', 'throughput', 'reliability'],
    promptFocus: 'Protect SLOs, tail latency, memory/CPU headroom, capacity scaling, and safe rollback playbooks.'
  },
  {
    id: 'expert_data_governance',
    label: 'Data Governance & Privacy Specialist',
    domain: 'modeling',
    skills: ['turnmesh'],
    tools: ['read_file'],
    tags: ['governance', 'lineage', 'retention', 'consent', 'gdpr', 'lgpd', 'data-quality', 'access-policy', 'compliance'],
    promptFocus: 'Enforce data lineage, retention limits, consent boundaries, LGPD/GDPR compliance, and quality contracts.'
  }
])

function tokenize(text) {
  const cleaned = String(text || '').toLowerCase().replace(/[^a-z0-9_-]+/g, ' ').trim()
  if (!cleaned) return new Set()
  const out = new Set()
  for (const raw of cleaned.split(/\s+/)) {
    out.add(raw)
    if (raw.length > 3 && raw.endsWith('s')) out.add(raw.slice(0, -1))
    if (raw.includes('-') || raw.includes('_')) {
      for (const part of raw.split(/[-_]+/)) {
        if (part) {
          out.add(part)
          if (part.length > 3 && part.endsWith('s')) out.add(part.slice(0, -1))
        }
      }
    }
  }
  return out
}

function normalizePhrase(text) {
  return ` ${String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `
}

function hasTagMatch(tag, fieldTokens, fieldPhrase) {
  if (fieldTokens.has(tag)) return true
  if (tag.includes('-') || tag.includes('_')) {
    const phrase = ` ${tag.replace(/[-_]+/g, ' ')} `
    return fieldPhrase.includes(phrase)
  }
  return false
}

function scoreEntry(entry, fields) {
  let score = 0
  const matchedTags = []
  const weights = [
    { name: 'tags', weight: 3, tokens: fields.tagsTokens, phrase: fields.tagsPhrase },
    { name: 'title', weight: 2, tokens: fields.titleTokens, phrase: fields.titlePhrase },
    { name: 'desc', weight: 1, tokens: fields.descTokens, phrase: fields.descPhrase }
  ]
  for (const tag of entry.tags) {
    let best = 0
    for (const f of weights) {
      if (hasTagMatch(tag, f.tokens, f.phrase)) {
        best = Math.max(best, f.weight)
      }
    }
    if (best > 0) {
      score += best
      matchedTags.push(tag)
    }
  }
  return { entry, score, matchedTags }
}

/**
 * Deterministic Task <-> Archetype / Specialist Experts / Skills matchmaking.
 * Weights: explicit tags (3) > title (2) > description (1). Drops `project`
 * to prevent project-name keyword leakage, uses token-bounded phrase matching,
 * and exposes `ties` and `catalogVersion` for deterministic event persistence.
 */
export function matchTaskToAgents(task = {}, { maxExperts = 3 } = {}) {
  const tagsRaw = Array.isArray(task.tags) ? task.tags.join(' ') : ''
  const titleRaw = [task.title, task.taskType, task.kind].filter(Boolean).join(' ')
  const descRaw = String(task.description || '')

  const fields = {
    tagsTokens: tokenize(tagsRaw),
    tagsPhrase: normalizePhrase(tagsRaw),
    titleTokens: tokenize(titleRaw),
    titlePhrase: normalizePhrase(titleRaw),
    descTokens: tokenize(descRaw),
    descPhrase: normalizePhrase(descRaw)
  }

  const rankedRoles = AGENT_ARCHETYPES
    .map((e) => scoreEntry(e, fields))
    .sort((a, b) => b.score - a.score)

  const primary = rankedRoles[0].score > 0
    ? rankedRoles[0]
    : { entry: AGENT_ARCHETYPES.find((a) => a.id === 'backend_engineer'), score: 0, matchedTags: ['default'] }

  const ties = primary.score > 0
    ? rankedRoles.slice(1).filter((r) => r.score === primary.score).map((r) => r.entry.id)
    : []

  const secondaryRoles = rankedRoles
    .slice(1)
    .filter((r) => r.score >= 2)
    .slice(0, 2)

  const experts = SPECIALIST_EXPERTS
    .map((e) => scoreEntry(e, fields))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxExperts)

  const skills = new Set(primary.entry.skills)
  const tools = new Set(primary.entry.tools)
  for (const ex of experts) {
    for (const s of ex.entry.skills) skills.add(s)
    for (const t of ex.entry.tools) tools.add(t)
  }

  return {
    catalogVersion: CATALOG_VERSION,
    archetype: primary.entry,
    secondaryArchetypes: secondaryRoles.map((r) => r.entry),
    ties,
    experts: experts.map((e) => e.entry),
    skills: [...skills],
    tools: [...tools],
    score: primary.score + experts.reduce((sum, e) => sum + e.score, 0),
    reasons: [
      `primary:${primary.entry.id}(${primary.matchedTags.join(',') || 'default'})`,
      ...experts.map((e) => `expert:${e.entry.id}(${e.matchedTags.join(',')})`)
    ]
  }
}

export function listCatalog() {
  return {
    catalogVersion: CATALOG_VERSION,
    archetypes: AGENT_ARCHETYPES,
    experts: SPECIALIST_EXPERTS
  }
}
