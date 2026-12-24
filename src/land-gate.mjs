import { spawnSync } from 'node:child_process'
import { checkLanding, isBookkeeping, parseNumstat } from './contract.mjs'
import { validateOutcome } from './outcome.mjs'

/**
 * One answer to "may this story merge?" (TM-141).
 *
 * The outcome names the commit that was reviewed (`outcome.commit`). Only
 * coordinator files may change after it, so a fix nobody looked at cannot slip
 * in. Every missing or unreadable piece of evidence is a reason to refuse.
 */
export function landGate({ taskId, contract, outcome, changes, changedSinceReview }) {
  const reasons = []
  let landing = null
  if (!contract) reasons.push('the story has no contract')
  else {
    try {
      landing = checkLanding({ ...contract, taskId }, changes)
      if (landing.actual.files === 0) reasons.push('the branch changes nothing outside coordinator files')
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
      const late = changedSinceReview.filter((file) => !isBookkeeping(file))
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

const sinceBase = (cwd, base, to) => diff(cwd, git(cwd, 'merge-base', '--end-of-options', base, to).trim(), to)

/** What HEAD changed since it left `base`. Uncommitted work would be missing, so it is refused. */
export function branchChanges(base = 'origin/main', cwd = process.cwd()) {
  if (git(cwd, 'status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none').trim()) throw new Error('commit or remove local changes first')
  return sinceBase(cwd, base, 'HEAD')
}

/**
 * Files changed since the reviewed commit, or null if that commit is unknown or
 * not in this branch's own history. Files that only `base` changed are left out,
 * so bringing the branch up to date does not undo its review.
 */
export function changedSince(commit, base = 'origin/main', cwd = process.cwd()) {
  if (typeof commit !== 'string' || !/^[0-9a-f]{7,64}$/.test(commit)) return null
  const contains = (older, newer) => spawnSync('git', ['merge-base', '--is-ancestor', older, newer], { cwd }).status === 0
  // A commit already in the base holds none of this branch's work, so it can't be what was reviewed.
  if (!contains(commit, 'HEAD') || contains(commit, base)) return null
  const own = new Set([...sinceBase(cwd, base, commit), ...sinceBase(cwd, base, 'HEAD')].map((c) => c.file))
  return diff(cwd, commit, 'HEAD').map((c) => c.file).filter((file) => own.has(file))
}
