import { spawnSync } from 'node:child_process'
import { BOOKKEEPING, checkLanding, isBookkeeping, parseNumstat } from './contract.mjs'
import { validateOutcome } from './outcome.mjs'

/**
 * One answer to "may this story merge?" (TM-141).
 *
 * The outcome names the commit that was reviewed (`outcome.commit`). Only
 * coordinator files may change after it, so a fix nobody looked at cannot slip
 * in. Every missing or unreadable piece of evidence is a reason to refuse.
 * Pass an empty `bookkeeping` for another repository, where no file is the coordinator's.
 */
export function landGate({ taskId, contract, outcome, changes, changedSinceReview, bookkeeping = BOOKKEEPING }) {
  const reasons = []
  let landing = null
  if (!contract) reasons.push('the story has no contract')
  else {
    try {
      landing = checkLanding({ ...contract, taskId }, changes, { bookkeeping })
      if (landing.actual.files === 0) reasons.push(bookkeeping.length ? 'the branch changes nothing outside coordinator files' : 'the branch changes nothing')
      if (landing.outOfScope.length) reasons.push(`files outside the contract: ${landing.outOfScope.join(', ')}`)
      for (const k of landing.oversize) reasons.push(`${k}: ${landing.actual[k]}, contract allows ${landing.declared[k]}`)
    } catch (err) { reasons.push(err.message) }
  }

  if (outcome === undefined || outcome === null) reasons.push('no review outcome is recorded')
  else {
    const { ok, errors } = validateOutcome(outcome)
    if (!ok) reasons.push(`the review outcome is invalid: ${errors.join('; ')}`)
    else {
      const { raw, corrected } = outcome
      if (outcome.taskId !== taskId) reasons.push(`the review outcome is for ${outcome.taskId}`)
      if (corrected.testsPassed !== true) reasons.push(corrected.testsPassed === false ? 'tests failed' : 'test result is unknown')
      if (corrected.openFindings) reasons.push(`${corrected.openFindings} review finding(s) still open`)
      if (raw.confirmedFindings && !corrected.reReviewed) reasons.push('the fixes were not reviewed again')
    }
    if (!Array.isArray(changedSinceReview)) reasons.push('the reviewed commit is missing or not part of this branch')
    else {
      const late = changedSinceReview.filter((file) => !isBookkeeping(file, bookkeeping))
      if (late.length) reasons.push(`changed after the review: ${late.join(', ')}`)
    }
  }
  return { ok: reasons.length === 0, taskId, reasons, landing }
}

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (r.status !== 0) throw new Error((r.stderr || r.error?.message || 'git failed').trim().split('\n')[0])
  return r.stdout
}

/** Files and lines changed between two commits. Plumbing with explicit flags: personal git settings must not hide changes. */
const diff = (cwd, from, to) => parseNumstat(git(cwd, 'diff-tree', '-r', '--numstat', '-z', '--no-renames', '--no-relative', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', from, to))

/** What HEAD changed since it left `base`. Uncommitted work would be missing, so it is refused. */
export function branchChanges(base = 'origin/main', cwd = process.cwd()) {
  if (git(cwd, 'status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none').trim()) throw new Error('commit or remove local changes first')
  return diff(cwd, git(cwd, 'merge-base', '--end-of-options', base, 'HEAD').trim(), 'HEAD')
}

/**
 * Files changed after the reviewed commit, or null if that commit is unknown or
 * not on this branch's own line of work. Walks the commits one by one: an update
 * from `base` counts only where it conflicted or was edited by hand, and any
 * other commit counts in full, even if a later one undoes it.
 */
export function changedSince(commit, base = 'origin/main', cwd = process.cwd()) {
  if (typeof commit !== 'string' || !/^[0-9a-f]{7,64}$/.test(commit)) return null
  const contains = (older, newer) => spawnSync('git', ['merge-base', '--is-ancestor', older, newer], { cwd }).status === 0
  // A commit already in the base holds none of this branch's work, so it can't be what was reviewed.
  if (!contains(commit, 'HEAD') || contains(commit, base)) return null
  const files = new Set()
  let previous = git(cwd, 'rev-parse', '--verify', `${commit}^{commit}`).trim()
  for (const row of git(cwd, 'rev-list', '--first-parent', '--reverse', '--parents', `${previous}..HEAD`).trim().split('\n').filter(Boolean)) {
    const [sha, first, ...others] = row.split(' ')
    if (first !== previous) return null
    const update = others.length === 1 && contains(others[0], base) ? cleanMerge(cwd, first, others[0]) : { tree: first, conflicts: [] }
    for (const file of [...update.conflicts, ...diff(cwd, update.tree, sha).map((c) => c.file)]) files.add(file)
    previous = sha
  }
  return [...files]
}

/** What git alone makes of a merge, and the files it could not settle. */
function cleanMerge(cwd, ours, theirs) {
  const r = spawnSync('git', ['merge-tree', '--write-tree', '--no-messages', '--name-only', '-z', ours, theirs], { cwd, encoding: 'utf8' })
  const [tree, ...conflicts] = (r.stdout ?? '').split('\0')
  if (![0, 1].includes(r.status) || !/^[0-9a-f]{40,64}$/.test(tree)) throw new Error('cannot check an update from the base branch (needs git 2.38 or later)')
  return { tree, conflicts: conflicts.filter(Boolean) }
}

/**
 * Story ids named at the end of a pull request title, as in "fix: x (TM-12)".
 * Ids elsewhere in the title are only mentions, and so are terms like "UTF-8"
 * whose prefix no story in `known` uses. Throws on a group that names stories
 * but can't be read, such as the range "TM-1..3".
 */
export function titleStories(title, known) {
  const group = /\(([^()]*)\)\s*$/.exec(String(title ?? ''))?.[1] ?? ''
  const prefixes = new Set(known.map((id) => String(id).split('-')[0]))
  if (![...group.matchAll(/([A-Z]{2,})-\d/g)].some((m) => prefixes.has(m[1]))) return []
  const ids = group.split(/\s*[,&]\s*|\s+/).filter(Boolean)
  const bad = ids.filter((id) => !/^[A-Z]{2,}-\d+$/.test(id))
  if (bad.length) throw new Error(`cannot read story ids in the title: ${bad.join(', ')}`)
  return [...new Set(ids)]
}
