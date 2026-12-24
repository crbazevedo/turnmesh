/** Statuses of a task that some harness is already working on. */
export const ACTIVE = new Set(['despachada', 'em_curso', 'revisao', 'integracao'])

export const POLICIES = {
  reconciled_completed: { action: 'reconcile_completed', toStatus: 'concluida', autoRecover: true, deepRca: false },
  superseded: { action: 'archive_superseded', toStatus: 'arquivada', autoRecover: true, deepRca: false },
  rate_limit: { action: 'cooldown_failover', toStatus: 'pronta', autoRecover: true, deepRca: false },
  auth_required: { action: 'escalate_human', toStatus: 'bloqueada', autoRecover: false, deepRca: false },
  sandbox_blocked: { action: 'reconcile_or_escalate', toStatus: 'bloqueada', autoRecover: false, deepRca: true },
  command_not_found: { action: 'fix_env_retry', toStatus: 'pronta', autoRecover: true, deepRca: false },
  timeout_unresponsive: { action: 'diagnose_deep_rca', toStatus: 'bloqueada', autoRecover: false, deepRca: true },
  process_crash: { action: 'retry_with_backoff', toStatus: 'pronta', autoRecover: true, deepRca: true },
  unknown: { action: 'escalate_rca', toStatus: 'bloqueada', autoRecover: false, deepRca: true }
}

/** Why a run stopped, when the run itself knows. These need no guess from its text. */
export const FAILURE_KINDS = Object.freeze(['rate_limit', 'auth_required', 'sandbox_blocked', 'command_not_found', 'timeout_unresponsive', 'process_crash'])

export function backoffMs(attempts = 1, baseMs = 15000, maxMs = 300000) {
  const exp = Math.max(0, Number(attempts) - 1)
  return Math.min(maxMs, baseMs * (2 ** exp))
}

/** Text ready for the word rules: no stack frames, test names, file paths, options or protocol versions, and joined names such as `quotaExceeded` split. */
const plain = (text) => text
  .replace(/^[ \t]+at .*$|, line \d+, in \w+$|^[ \t]*(?:Collecting|Downloading|Installing) \S+|^[ \t]*test \S+ \.\.\. \w+|\(reading '[^'\n]{1,100}'\)|(?<![\w.])[\w.]{0,200}\btest_\w+|\bTest[A-Z]\w+(?:\/\S+)?|\b[\w.$]{1,100} is not (?:defined|a function)\b/gm, '')
  .replace(/\b(module|package) (['"`])[^'"`\n]{1,200}\2/gi, '$1')
  .replace(/[\\/][([][\w.-]+[)\]](?=[\\/])/g, '/x')
  .replace(/[\w@.~\\/-]+/g, (token) => {
    if (/^http\//i.test(token)) return 'http'
    if (/^--[a-z]/i.test(token)) return '<option>'
    const isPath = /[\w-]\.(?:[a-z]\w{0,4}|svelte|gradle|graphql)$/i.test(token.slice(-200)) || token.split(/[\\/]/, 4).length > 3 || /^[^\\/]+[\\/][^\\/]+[\\/]/.test(token)
    return isPath ? '<path>' : token
  })
  .replace(/([a-z\d])([A-Z])|([A-Z])(?=[A-Z][a-z])/g, (m, a, b) => (b ? `${a} ${b}` : `${m} `))
  .toLowerCase()

/** Whole words, also inside identifiers like `rate_limit_error`. */
const words = (...list) => new RegExp(`(?<![a-z0-9]|[a-z0-9.][/\\\\])(?:${list.join('|')})(?![a-z0-9])`)

/** An HTTP status where the words around it say so. Alone, the digits are usually a line number or a count. */
const httpStatus = (code, name) => new RegExp(
  `(?<![a-z0-9])(?:https?|status(?:[ _]?code)?|code|error|returned|received|response|got|with|request failed|rejected)(?: of)?["'\\s:=([]{1,4}e?${code}(?![\\w.:,]*\\d|\\s+(?:rows?|tests?|errors?|warnings?|issues?|problems?|records?|modules?|seconds?|files?|lines?|items?|results?|times?|bytes?|ms)\\b)|(?<![\\w:.]|\\S\\(|line )${code}\\W{0,3}(?:status|client|error|${name})(?![a-z0-9(])`)

const RATE_LIMITED = [
  words('5-hour limit', 'rate[ _-]?limit(?:s|ed|ing)?', 'quotas?', 'too many requests', 'out of (?:usage )?credits'),
  /(?<![a-z0-9])limit(?![a-z0-9]).{0,200}(?<![a-z0-9])resets(?![a-z0-9])/, httpStatus(429, 'too many|rate|resource|quota')
]
const AUTH_REQUIRED = [
  words('o?auth2?', 'invalid_grant', 'bad credentials', '(?:re-?)?authenticat(?:e|es|ed|ing|ion)', 'authori[sz](?:e|es|ed|ing|ation)', 'unauthori[sz]ed', 'unauthenticated', 'login', 'log in', 'not logged in', 'token (?:has |is )?(?:been )?expired'),
  httpStatus(401, 'unauthori[sz]ed|invalid|incorrect|missing|expired')
]
// The Portuguese words in the rules below match input (run logs and reasons). Keep them.
const HUNG = [/sem resposta final|parada desde|parada em/, words('(?<!set |clear )timeouts?', 'timed out(?!["\']?\\s{0,3}[:=]\\s{0,3}(?:false|null|undefined|0))', 'etimedout', 'hung')]
const matches = (rules, text) => rules.some((rule) => rule.test(text))

/** The latest sign of life of a running task; -Infinity when no time is readable. */
export const lastSign = (item) => Math.max(...['dispatchedAt', 'startedAt', 'started_at', 'updatedAt', 'updated_at']
  .map((key) => (typeof item[key] === 'number' ? item[key] : Date.parse(item[key]))).filter(Number.isFinite))

export function classifyFailure(item, opts = {}) {
  const now = opts.now ?? Date.now()
  const staleSec = opts.staleSec ?? 600
  const text = [item.block, item.error, item.note, item.reason, opts.logText]
    .filter(Boolean)
    .join(' \n ')
  const lower = text.toLowerCase()
  const said = plain(text)

  if (opts.transcriptResult?.ok && opts.transcriptResult?.text) {
    return {
      category: 'reconciled_completed',
      confidence: 'high',
      evidence: `Completed output detected (${opts.transcriptResult.steps ?? '?'} steps).`,
      policy: POLICIES.reconciled_completed
    }
  }
  // Before any text rule: on a running task, that text may describe an earlier attempt.
  const timed = ACTIVE.has(item.status) && Number.isFinite(lastSign(item))
  if (timed) {
    const silentMs = now - lastSign(item)
    const ageSec = Math.floor(silentMs / 1000)
    if (silentMs >= staleSec * 1000) {
      return {
        category: 'timeout_unresponsive',
        confidence: 'medium',
        evidence: `Active (${item.status}) without progress for ${ageSec}s (threshold ${staleSec}s).`,
        policy: POLICIES.timeout_unresponsive
      }
    }
  }
  if (!ACTIVE.has(item.status) && FAILURE_KINDS.includes(item.failureKind)) {
    return {
      category: item.failureKind,
      confidence: 'high',
      evidence: text.slice(0, 200) || 'reported by the run',
      ...(item.failureKind === 'process_crash' && { nextRetryAt: new Date(now + backoffMs(item.attempts || 1)).toISOString() }),
      policy: POLICIES[item.failureKind]
    }
  }
  if (/substitu[ií]da|superseded|replaced by/.test(lower)) {
    return { category: 'superseded', confidence: 'high', evidence: text.slice(0, 200), policy: POLICIES.superseded }
  }
  if (matches(RATE_LIMITED, said)) {
    return { category: 'rate_limit', confidence: 'high', evidence: text.slice(0, 200), policy: POLICIES.rate_limit }
  }
  if (matches(AUTH_REQUIRED, said)) {
    return { category: 'auth_required', confidence: 'high', evidence: text.slice(0, 200), policy: POLICIES.auth_required }
  }
  if (/bypasssandbox|sandbox|operation not permitted|permission denied/.test(lower)) {
    return { category: 'sandbox_blocked', confidence: 'high', evidence: text.slice(0, 200), policy: POLICIES.sandbox_blocked }
  }
  if (/c[oó]digo 127|exit code 127|command not found|enoent/.test(lower)) {
    return { category: 'command_not_found', confidence: 'high', evidence: text.slice(0, 200), policy: POLICIES.command_not_found }
  }
  // With a known start time, only the clock above says a running task hung.
  if (!timed && matches(HUNG, said)) {
    return { category: 'timeout_unresponsive', confidence: 'medium', evidence: text.slice(0, 200), policy: POLICIES.timeout_unresponsive }
  }
  if (/sigkill|sigterm|segfault|crashed|exit code [1-9]|saiu com c[oó]digo [1-9]/.test(lower)) {
    const retryAt = new Date(now + backoffMs(item.attempts || 1)).toISOString()
    return {
      category: 'process_crash',
      confidence: 'medium',
      evidence: text.slice(0, 200),
      nextRetryAt: retryAt,
      policy: POLICIES.process_crash
    }
  }
  return { category: 'unknown', confidence: 'low', evidence: text.slice(0, 200) || 'no evidence', policy: POLICIES.unknown }
}

export function triageTasks(tasks, opts = {}) {
  const readTranscript = opts.readTranscript ?? (() => null)
  const findings = []
  for (const item of tasks) {
    const isFailed = item.status === 'falhou' || item.status === 'failed' || item.status === 'erro'
    const isActive = ACTIVE.has(item.status)
    if (!isFailed && !isActive) continue
    const transcriptResult = item.runId ? readTranscript(item) : null
    const diagnosis = classifyFailure(item, { ...opts, transcriptResult })
    if (isActive && diagnosis.category !== 'timeout_unresponsive' && diagnosis.category !== 'reconciled_completed') continue
    findings.push({ id: item.id, harness: item.harness, status: item.status, ...diagnosis })
  }
  const byCategory = {}
  for (const f of findings) byCategory[f.category] = (byCategory[f.category] || 0) + 1
  return {
    at: new Date(opts.now ?? Date.now()).toISOString(),
    totalIssues: findings.length,
    byCategory,
    autoRecoverable: findings.filter((f) => f.policy.autoRecover).length,
    needsDeepRca: findings.filter((f) => f.policy.deepRca).length,
    findings
  }
}
