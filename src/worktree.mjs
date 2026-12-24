import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'

function safeId(id) {
  return String(id).replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'task'
}

const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' })
  return { ok: r.status === 0, out: (r.stdout || '').trim(), error: (r.stderr || r.stdout || r.error?.message || 'git failed').trim() }
}

/** Whether `target` is a worktree of `repoDir`, itself the top folder, with `branch` checked out. */
function isWorktreeOn(repoDir, target, branch) {
  const top = git(target, 'rev-parse', '--show-toplevel')
  const common = (cwd) => { const r = git(cwd, 'rev-parse', '--git-common-dir'); return r.ok ? realpathSync(resolve(cwd, r.out)) : null }
  return top.ok && realpathSync(top.out) === realpathSync(target) &&
    common(target) !== null && common(target) === common(repoDir) &&
    git(target, 'symbolic-ref', '--short', 'HEAD').out === branch
}

/** Earlier work kept under the same name is never touched: the next free name is used instead. */
export function createWorktree(repoDir, taskId, baseDir) {
  mkdirSync(baseDir, { recursive: true })
  const sid = safeId(taskId)
  for (let n = 1; ; n++) {
    const name = n === 1 ? sid : `${sid}-${n}`
    const branch = `turnmesh/${name}`
    const target = join(baseDir, name)
    if (existsSync(target)) {
      if (isWorktreeOn(repoDir, target, branch)) return { ok: true, path: target, branch, reused: true }
      return { ok: false, path: null, branch, error: `${target} exists but is not a worktree on ${branch}` }
    }
    if (git(repoDir, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`).ok) continue
    const r = git(repoDir, 'worktree', 'add', '-b', branch, target, 'HEAD')
    return r.ok ? { ok: true, path: target, branch, reused: false } : { ok: false, path: null, branch, error: r.error }
  }
}

/**
 * Removes a task folder and its branch only as far as nothing is lost. Returns
 * what was kept as `{ path, branches }`, or null. Uncommitted edits keep the
 * folder; commits missing from the main checkout's HEAD keep their branch.
 * Files git ignores go with the folder.
 */
export function releaseWorktree(repoDir, { path, branch }) {
  const head = git(path, 'symbolic-ref', '--quiet', '--short', 'HEAD')
  const branches = [...new Set([head.ok ? head.out : branch, branch])]
  // Commits made on no branch would become unreachable with the folder.
  const reachable = head.ok || git(path, 'for-each-ref', '--count=1', '--contains', 'HEAD', 'refs/heads').out !== ''
  // Without --force git refuses a folder with edits. The setting makes it see new files too.
  if (!reachable || !git(repoDir, '-c', 'status.showUntrackedFiles=normal', 'worktree', 'remove', path).ok) return { path, branches }
  const kept = branches.filter((name) => {
    if (!git(repoDir, 'show-ref', '--verify', '--quiet', `refs/heads/${name}`).ok) return false
    return git(repoDir, 'rev-list', '--count', `refs/heads/${name}`, '--not', 'HEAD', '--').out !== '0'
  })
  if (!kept.includes(branch)) git(repoDir, 'branch', '-D', branch)
  return kept.length ? { path: null, branches: kept } : null
}
