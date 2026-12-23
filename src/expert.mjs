/**
 * Expert Unblock & Human-Escalation Gate (`turnmesh-expert-unblock`).
 *
 * Keeps multi-harness sessions autonomous on technical/architectural questions:
 * only irreversible external actions escalate to the human user.
 */

export const HUMAN_ESCALATION_CATEGORIES = Object.freeze(new Set([
  'public_release',
  'spend_money',
  'auth_credentials',
  'delete_user_data',
  'legal_policy'
]))

/**
 * Returns whether a decision genuinely requires human confirmation.
 * Technical, layout, API, testing, and sequencing choices self-unblock via Expert Agents.
 */
export function shouldEscalateToHuman({ category = 'technical', reversible = true } = {}) {
  if (HUMAN_ESCALATION_CATEGORIES.has(category)) {
    return { escalate: true, reason: `irreversible_or_external:${category}`, route: 'human_gate' }
  }
  if (reversible === false) {
    return { escalate: true, reason: 'irreversible_action', route: 'human_gate' }
  }
  return { escalate: false, reason: 'technical_self_unblock', route: 'expert_agent' }
}

/**
 * Dynamically builds a grounded prompt for a specialist Expert Agent so the
 * orchestrator resolves technical ambiguity from project vision, repo context,
 * and engineering principles instead of blocking on the user.
 */
export function buildExpertPrompt({
  project = 'turnmesh',
  role = 'Principal Systems Architect',
  question,
  contextPaths = [],
  principles = [],
  constraints = ['Prefer minimal, reversible diffs', 'Keep CI green', 'Zero unnecessary dependencies']
} = {}) {
  if (typeof question !== 'string' || !question.trim()) {
    throw new TypeError('question must be a non-empty string')
  }
  const lines = [
    `You are acting as a **${role}** advising the **${project}** project.`,
    'The user is non-technical and must NOT be blocked by engineering questions.',
    'Make the strongest pragmatic, evidence-grounded technical decision and return:',
    '1. **Decision** (clear, single recommendation)',
    '2. **Options Considered** (2–3 concise bullets with trade-offs)',
    '3. **Rationale** (tied to project vision, principles, and repo state)',
    '4. **Rollback / Risk** (how to reverse if assumptions change)',
    '',
    `## Question`,
    question.trim()
  ]
  if (contextPaths.length) {
    lines.push('', '## Context Files to Read', ...contextPaths.map((p) => `- \`${p}\``))
  }
  if (principles.length) {
    lines.push('', '## Project Principles & Original Vision', ...principles.map((p) => `- ${p}`))
  }
  if (constraints.length) {
    lines.push('', '## Constraints', ...constraints.map((c) => `- ${c}`))
  }
  return lines.join('\n')
}
