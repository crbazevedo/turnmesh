import { createHash } from 'node:crypto'
import { validateOutcome } from './outcome.mjs'

/**
 * Task contract and size-based admission (TM-130).
 *
 * A contract states, before work starts, what "done" means, which paths the
 * task may write and how big the change is expected to be. Admission uses that
 * declared size, never a judged difficulty. Anything undeclared is sent back
 * for clarification: an unknown size is not a small one.
 *
 * Contract: { taskId, doneCriteria: [{ id, text }], writeScope: ['src/a.mjs', 'docs/'], size: { files, lines } }
 * A scope entry ending in "/" covers a directory; any other entry is one file.
 * `project` is optional and names the repository the paths belong to.
 * An empty writeScope is an explicit promise to write nothing. Leave out files
 * the coordinator updates when landing any task (roadmap, backlog, changelog):
 * listing them would make every pair of tasks overlap.
 */

/** Starting points, not measured thresholds. Override them per project. */
export const DEFAULT_LIMITS = Object.freeze({ files: 10, lines: 500 })

const isText = (v) => typeof v === 'string' && v.trim() !== ''
const isCount = (v) => Number.isInteger(v) && v >= 0

/** Why `entry` is not a normalized path inside the repository, or null. */
function pathProblem(entry) {
  if (!isText(entry) || entry !== entry.trim()) return 'must be a non-empty path'
  if (/[\u0000-\u001f\u007f]/.test(entry)) return 'must not contain control characters'
  if (/^[a-z]:/i.test(entry)) return 'must not name a drive'
  const parts = entry.replace(/\/$/, '').split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return 'must be a normalized path inside the repository'
  return null
}

/** Wildcards are refused only in declarations; real file names may contain brackets. */
function scopeProblem(entry) {
  return pathProblem(entry) ?? (/[*?[\]{}\\]/.test(entry) ? 'must not use wildcards or backslashes' : null)
}

export function contractGaps(contract) {
  const gaps = []
  if (!isText(contract?.taskId)) gaps.push('taskId is missing')
  // Copies turn array holes, which some() and filter() skip, into visible undefined entries.
  const criteria = Array.isArray(contract?.doneCriteria) ? [...contract.doneCriteria] : null
  if (!criteria?.length) gaps.push('doneCriteria needs at least one criterion')
  else {
    if (criteria.some((c) => !isText(c?.id) || !isText(c?.text))) gaps.push('each done-criterion needs id and text')
    if (new Set(criteria.map((c) => c?.id)).size !== criteria.length) gaps.push('done-criterion ids must be unique')
  }
  const scope = contract?.writeScope
  if (!Array.isArray(scope)) gaps.push('writeScope is missing')
  else for (const entry of scope) {
    const problem = scopeProblem(entry)
    if (problem) gaps.push(`writeScope entry ${JSON.stringify(entry)} ${problem}`)
  }
  for (const key of ['files', 'lines']) {
    if (!isCount(contract?.size?.[key])) gaps.push(`size.${key} must be declared as a whole number`)
  }
  return gaps
}

const projectKey = ({ project }) => project.trim().normalize('NFC').toLowerCase()

/** Ignores case and Unicode form, because the default macOS filesystem does. */
export function scopesOverlap(a, b) {
  const norm = (p) => p.replace(/\/$/, '').normalize('NFC').toLowerCase()
  return a.some((x) => b.some((y) => {
    const [p, q] = [norm(x), norm(y)]
    return p === q || p.startsWith(`${q}/`) || q.startsWith(`${p}/`)
  }))
}

/**
 * Decides clarify → split → wait → admit, in that order. `active` holds the
 * contracts of tasks being worked on now; an active task whose scope is
 * unreadable blocks admission, since overlap cannot be ruled out. Work known to
 * be in another project never does: the same path there is another file.
 */
export function admitTask(contract, { active = [], limits = {} } = {}) {
  const max = { ...DEFAULT_LIMITS, ...limits }
  for (const key of ['files', 'lines']) if (!isCount(max[key])) throw new Error(`limits.${key} must be a whole number`)
  if (!Array.isArray(active)) throw new Error('active must be an array of contracts')

  const gaps = contractGaps(contract)
  if (gaps.length) return { action: 'clarify', reasons: gaps }

  const oversize = ['files', 'lines'].filter((k) => contract.size[k] > max[k])
  if (oversize.length) return { action: 'split', reasons: oversize.map((k) => `${k}: declared ${contract.size[k]}, limit ${max[k]}`) }

  if (contract.writeScope.length) {
    const elsewhere = (other) => isText(contract.project) && isText(other?.project) && projectKey(other) !== projectKey(contract)
    const conflicts = [...active].filter((other) => other?.taskId !== contract.taskId && !elsewhere(other)).flatMap((other) => {
      const name = isText(other?.taskId) ? other.taskId : 'unnamed active task'
      if (!Array.isArray(other?.writeScope) || [...other.writeScope].some(scopeProblem)) return [`${name} has no readable writeScope`]
      return scopesOverlap(contract.writeScope, other.writeScope) ? [`write scope overlaps ${name}`] : []
    })
    if (conflicts.length) return { action: 'wait', reasons: conflicts }
  }
  return { action: 'admit', reasons: [] }
}

/** Files changed outside the declared scope. Exact case, so a mismatch is reported. */
export function outOfScope(contract, changedFiles) {
  const gaps = contractGaps(contract)
  if (gaps.length) throw new Error(`invalid contract: ${gaps.join('; ')}`)
  return changedFiles.filter((file) => pathProblem(file) !== null || !contract.writeScope.some((entry) => entry.endsWith('/') ? file.startsWith(entry) : file === entry))
}

/** Files the coordinator updates when landing any task; never charged to the task. */
export const BOOKKEEPING = Object.freeze(['roadmap.json', 'BACKLOG.md', 'CHANGELOG.md', 'RETROS.md', 'rituals/'])

/** Whether `file` is one of the coordinator's own files. */
export const isBookkeeping = (file, list = BOOKKEEPING) => list.some((b) => b.endsWith('/') ? file.startsWith(b) : file === b)

/** Parses `git diff --numstat -z --no-renames`. Binary files have no line count (null). */
export function parseNumstat(text) {
  return text.split('\0').filter(Boolean).map((row) => {
    const m = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(row)
    if (!m) throw new Error(`unreadable numstat row: ${JSON.stringify(row)}`)
    return { file: m[3], lines: m[1] === '-' || m[2] === '-' ? null : Number(m[1]) + Number(m[2]) }
  })
}

/**
 * Compares what a task really changed with what it declared. Lines are added
 * plus removed. Binary files are listed, because their size cannot be compared.
 */
export function checkLanding(contract, changes, { bookkeeping = BOOKKEEPING } = {}) {
  const own = changes.filter(({ file }) => !isBookkeeping(file, bookkeeping))
  const undeclared = outOfScope(contract, own.map((c) => c.file))
  const actual = { files: own.length, lines: own.reduce((n, c) => n + (c.lines ?? 0), 0) }
  const oversize = ['files', 'lines'].filter((k) => actual[k] > contract.size[k])
  return {
    ok: undeclared.length === 0 && oversize.length === 0,
    outOfScope: undeclared,
    oversize,
    declared: { files: contract.size.files, lines: contract.size.lines },
    actual,
    unmeasured: own.filter((c) => c.lines === null).map((c) => c.file)
  }
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const digestId = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)
const commitId = s => typeof s === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(s) && !/^0+$/.test(s)
const identifier = s => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s)
const canonicalText = s => isText(s) && s.isWellFormed() && s === s.normalize('NFC')
const dataField = (obj, key) => {
  const d = Object.getOwnPropertyDescriptor(obj, key)
  return d?.enumerable && Object.hasOwn(d, 'value')
}

function record(obj, keys) {
  return obj != null && typeof obj === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(obj)) &&
    Reflect.ownKeys(obj).length === keys.length && keys.every(k => dataField(obj, k))
}

function requireField(valid) {
  if (!valid) throw new Error('invalid contract manifest')
}

function list(items) {
  requireField(Array.isArray(items) && Object.getPrototypeOf(items) === Array.prototype &&
    Reflect.ownKeys(items).length === items.length + 1)
  for (let i = 0; i < items.length; i++) requireField(dataField(items, i))
  return [...items]
}

function distinct(set, key) {
  requireField(!set.has(key))
  set.add(key)
}

/** contract.v1. Only explicitly projected data enters the digest. Hash actual artifact bytes. */
export function contractDigest(m) {
  requireField(record(m, ['schema', 'repository', 'story', 'revision', 'policy', 'doneCriteria', 'writeScope', 'size', 'spec', 'tests']))
  const { schema, repository, story, revision, policy, size, spec } = m
  requireField(schema === 'contract.v1' && identifier(story) && commitId(revision) && digestId(policy))
  requireField(isText(repository) && repository.split('/').length === 2 && repository.split('/').every(identifier))
  requireField(record(size, ['files', 'lines']) && [size.files, size.lines].every(n =>
    Number.isSafeInteger(n) && n >= 0 && !Object.is(n, -0)))

  const criteriaIds = new Set(), testIds = new Set(), scopePaths = new Set(), artifacts = new Set()
  const criteria = list(m.doneCriteria).map(c => {
    requireField(record(c, ['id', 'text']) && identifier(c.id) && canonicalText(c.text))
    distinct(criteriaIds, c.id)
    return [c.id, c.text]
  })
  const scope = list(m.writeScope)
  for (const path of scope) {
    requireField(canonicalText(path) && !scopeProblem(path))
    distinct(scopePaths, path.replace(/\/$/, '').toLowerCase())
  }
  const artifact = ({ path, bytes }) => {
    requireField(canonicalText(path) && !scopeProblem(path) && !path.endsWith('/') && Buffer.isBuffer(bytes))
    distinct(artifacts, path.toLowerCase())
    return [path, sha256(bytes)]
  }
  requireField(record(spec, ['path', 'bytes']))
  const specification = artifact(spec)
  const tests = list(m.tests).map(t => {
    requireField(record(t, ['id', 'path', 'bytes']) && identifier(t.id))
    distinct(testIds, t.id)
    return [t.id, ...artifact(t)]
  })
  requireField(criteria.length && tests.length)
  return sha256(JSON.stringify([schema, repository, story, revision, policy, criteria, scope,
    [size.files, size.lines], specification, tests]))
}

const refuse = reason => ({ ok: false, reason })
const verified = (receipt, kind, ...extra) =>
  record(receipt, ['kind', 'verified', 'digest', ...extra]) && receipt.kind === kind &&
  receipt.verified === true && digestId(receipt.digest)

function comparePin(records, observed) {
  const { approval, admission, review } = records
  if (!verified(approval, 'approval')) return refuse('approval')
  if (!record(observed, ['manifest', 'candidate', 'admission', 'outcome'])) return refuse('invalid')
  const { manifest, candidate, outcome } = observed
  const digest = contractDigest(manifest)
  if (digest !== approval.digest) return refuse('contract')
  if (!verified(admission, 'admission', 'id') || admission.digest !== digest ||
      !identifier(admission.id) || admission.id !== observed.admission) return refuse('admission')
  if (!verified(review, 'review', 'admission', 'candidate', 'outcome') || review.digest !== digest ||
      review.admission !== admission.id || !commitId(candidate) || review.candidate !== candidate ||
      !isText(outcome) || review.outcome !== outcome) return refuse('review')
  const projected = JSON.parse(outcome)
  if (!validateOutcome(projected).ok || projected.schema !== 'outcome.v1' ||
      projected.taskId !== manifest.story || !commitId(projected.commit)) return refuse('review')
  return { ok: true, reason: 'match' }
}

/**
 * Coordinator only. The trusted resolver authenticates current positive records.
 * Its observer reads the same immutable candidate used by the separate land gate.
 * No proposed reference, receipt or candidate identity is accepted from a caller.
 */
export function createContractGuard(context) {
  const { resolve, observe } = context ?? {}
  return () => {
    let records
    try {
      records = resolve()
      if (!record(records, ['approval', 'admission', 'review'])) return refuse('authority')
    } catch { return refuse('authority') }
    try { return comparePin(records, observe()) }
    catch { return refuse('invalid') }
  }
}
