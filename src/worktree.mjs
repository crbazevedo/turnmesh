import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { envFor } from './adapters.mjs'

function safeId(id) {
  // Git refuses "..", a dot at either end and a final ".lock" in a branch name.
  const safe = String(id).slice(0, 100).replace(/[^a-zA-Z0-9._-]+|\.{2,}/g, '-').replace(/^[-.]+|[-.]+$/g, '').replace(/\.lock$/i, '-lock') || 'task'
  // "a/b" and "a-b" are different tasks and must not share a folder.
  return safe === String(id) ? safe : `${safe}-${createHash('sha256').update(String(id)).digest('hex').slice(0, 8)}`
}

const gitWith = (env, cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, env: { ...envFor(cwd), ...env }, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  return { ok: r.status === 0, out: (r.stdout || '').trim(), error: (r.stderr || r.stdout || r.error?.message || 'git failed').trim() }
}
const git = (cwd, ...args) => gitWith({}, cwd, ...args)
/** Settings for a commit made here: a neutral author where git has none. */
const author = (cwd) => [['user.name', 'TurnMesh'], ['user.email', 'turnmesh@local']].flatMap(([key, value]) => git(cwd, 'config', key).out ? [] : ['-c', `${key}=${value}`])

const UNFINISHED = ['rebase-merge', 'rebase-apply', 'sequencer', 'MERGE_HEAD', 'MERGE_AUTOSTASH', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG']

/** Whether `target` is a worktree of `repoDir`, itself the top folder, with `branch` checked out. */
function isWorktreeOn(repoDir, target, branch) {
  const top = git(target, 'rev-parse', '--show-toplevel')
  const common = (cwd) => { const r = git(cwd, 'rev-parse', '--git-common-dir'); return r.ok ? realpathSync(resolve(cwd, r.out)) : null }
  return top.ok && realpathSync(top.out) === realpathSync(target) &&
    common(target) !== null && common(target) === common(repoDir) &&
    git(target, 'symbolic-ref', '--short', 'HEAD').out === branch
}

/** Earlier work kept under the same name is never touched: the next free name is used instead. A new folder starts from `baseRef`. */
export function createWorktree(repoDir, taskId, baseDir, baseRef = 'HEAD') {
  baseDir = resolve(baseDir)
  mkdirSync(baseDir, { recursive: true })
  const sid = safeId(taskId)
  for (let n = 1; ; n++) {
    // No task name produces a "+", so a numbered name never belongs to another task.
    const name = n === 1 ? sid : `${sid}+${n}`
    const branch = `turnmesh/${name}`
    const target = join(baseDir, name)
    if (existsSync(target)) {
      if (isWorktreeOn(repoDir, target, branch)) return { ok: true, path: target, branch, reused: true }
      return { ok: false, path: null, branch, error: `${target} exists but is not a worktree on ${branch}` }
    }
    if (git(repoDir, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`).ok) continue
    const r = git(repoDir, 'worktree', 'add', '-b', branch, target, baseRef)
    return r.ok ? { ok: true, path: target, branch, reused: false, base: git(target, 'rev-parse', 'HEAD').out } : { ok: false, path: null, branch, error: r.error }
  }
}

/**
 * Merges the work of several tasks, `[{ id, commit }]`, in a new folder that starts from the first.
 * If two do not merge cleanly, the folder and its branch are removed (no task has worked there yet) and `error` names them.
 */
export function combineWork(repoDir, wt, from) {
  const merge = (commit, ...how) => git(wt.path, '-c', 'core.hooksPath=/dev/null', '-c', 'rerere.enabled=false', ...author(wt.path),
    'merge', '-q', ...how, '--no-gpg-sign', '--no-verify-signatures', '-m', `Combine the work of ${from.map((f) => f.id).join(', ')}`, commit).ok
  const at = from.findIndex(({ commit }, i) => i > 0 && !merge(commit, '--ff'))
  if (at === -1) return { ...wt, base: git(wt.path, 'rev-parse', 'HEAD').out }
  const before = from.slice(0, at)
  const rival = before.find(({ commit }) => !git(wt.path, 'reset', '-q', '--hard', commit).ok || !merge(from[at].commit, '--no-ff', '--no-commit'))
  git(repoDir, 'worktree', 'remove', '--force', wt.path)
  git(repoDir, 'branch', '-D', wt.branch)
  return { ok: false, path: null, branch: wt.branch, error: `the work of ${(rival ? [rival] : before).map((f) => f.id).join(', ')} and ${from[at].id} does not merge cleanly` }
}

/** Everything in a task's folder, edits and new files too, as one commit. No branch, file or staged change is touched: see `landWork`. */
export function saveWork(path, base, message) {
  const dir = git(path, 'rev-parse', '--absolute-git-dir')
  const head = git(path, 'rev-parse', '--verify', 'HEAD')
  if (!dir.ok || !head.ok) return { ok: false, error: 'git could not read its folder' }
  if (UNFINISHED.some((name) => existsSync(join(dir.out, name)))) return { ok: false, error: 'it left a merge or rebase unfinished' }
  if (/^[a-z] /m.test(git(path, 'ls-files', '-v').out)) return { ok: false, error: 'it told git to overlook edits in some files' }
  const index = join(dir.out, 'turnmesh-index')
  try {
    copyFileSync(join(dir.out, 'index'), index)
    const added = gitWith({ GIT_INDEX_FILE: index }, path, 'add', '-A')
    const tree = gitWith({ GIT_INDEX_FILE: index }, path, 'write-tree')
    const diff = git(path, 'diff-tree', '-r', base, tree.out, '--')
    if (!added.ok || !tree.ok || !diff.ok) return { ok: false, error: 'git could not save its files' }
    // Git would record only a pointer to it, and its files would go with the folder.
    if (/^:\d+ 160000 /m.test(diff.out)) return { ok: false, error: 'it left another git project inside its folder' }
    if (tree.out === git(path, 'rev-parse', 'HEAD^{tree}').out) return { ok: true, commit: head.out }
    const made = git(path, ...author(path), 'commit-tree', tree.out, '-p', head.out, '-m', message)
    return made.ok ? { ok: true, commit: made.out } : { ok: false, error: 'git could not commit its files' }
  } finally {
    rmSync(index, { force: true })
  }
}

/** Puts a commit from `saveWork` on the task's own branch, even if the folder is on another. Files stay as they are. */
export function landWork(path, branch, commit) {
  if (git(path, 'symbolic-ref', 'HEAD').out !== `refs/heads/${branch}`) return git(path, 'update-ref', `refs/heads/${branch}`, commit).ok
  return git(path, 'rev-parse', 'HEAD').out === commit || git(path, 'reset', '-q', commit).ok
}

/**
 * Removes a task folder and its branch only as far as nothing is lost. Returns
 * what was kept as `{ path, branches }`, or null. Uncommitted edits, and commits
 * on no branch, keep the folder. Commits missing from the main checkout's HEAD
 * and from `base`, where the task started, keep their branch, whichever branch the task made them on. Files git ignores
 * go with the folder; `keep` only reports; stashes stay in the repository but are not reported.
 */
export function releaseWorktree(repoDir, { path, branch, base = null }, { keep = false } = {}) {
  const main = git(repoDir, 'rev-parse', '--verify', 'HEAD').out
  // Every commit this folder had checked out. Only those already in `main` are safe without a branch.
  const seen = git(path, 'log', '-g', '--format=%H', 'HEAD', '--').out.split('\n').filter(Boolean)
  const head = git(path, 'rev-parse', '--verify', 'HEAD')
  const news = (cwd, revs, ...not) => git(cwd, 'rev-list', ...revs, '--not', main, ...(base ? [base] : []), ...not, '--')
  const made = news(path, [head.out, ...seen])
  const stray = news(path, [head.out, ...seen], '--branches')
  // Git does not notice edits in files marked "assume unchanged" or "skip worktree".
  const files = git(path, 'ls-files', '-v')
  const plain = files.ok && !files.out.split('\n').some((row) => /^[a-zS] /.test(row))
  // An unfinished merge or rebase can hold edits that no branch, stash or file shows.
  const dir = git(path, 'rev-parse', '--absolute-git-dir')
  const settled = dir.ok && !UNFINISHED.some((name) => existsSync(join(dir.out, name)))
  // Without --force git refuses a folder with edits. The setting makes it see new files too.
  const removed = !keep && head.ok && seen.length > 0 && made.ok && stray.ok && !stray.out && plain && settled && git(repoDir, '-c', 'status.showUntrackedFiles=normal', 'worktree', 'remove', path).ok
  const tips = made.out.split('\n').filter((sha) => sha === head.out || seen.includes(sha))
  const holding = made.ok && tips.length ? git(repoDir, 'for-each-ref', '--format=%(refname:lstrip=2)', ...tips.flatMap((sha) => ['--contains', sha]), 'refs/heads').out.split('\n').filter(Boolean) : []
  if (!removed) return { path: existsSync(path) ? path : null, branches: [...new Set([branch, ...holding])] }
  const own = news(repoDir, [`refs/heads/${branch}`])
  if (own.ok && !own.out) git(repoDir, 'branch', '-D', branch)
  else if (own.ok && !holding.includes(branch)) holding.push(branch)
  return holding.length ? { path: null, branches: holding } : null
}
