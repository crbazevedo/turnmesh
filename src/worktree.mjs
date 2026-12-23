import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

function safeId(id) {
  return String(id).replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'task'
}

export function createWorktree(repoDir, taskId, baseDir) {
  const sid = safeId(taskId)
  const branch = `turnmesh/${sid}`
  const target = join(baseDir, sid)
  mkdirSync(baseDir, { recursive: true })
  if (existsSync(target)) return { ok: true, path: target, branch, reused: true }

  const r = spawnSync('git', ['worktree', 'add', '-b', branch, target, 'HEAD'], {
    cwd: repoDir,
    encoding: 'utf8'
  })
  if (r.status !== 0) {
    return { ok: false, path: null, branch, error: (r.stderr || r.stdout || '').trim() }
  }
  return { ok: true, path: target, branch, reused: false }
}

export function removeWorktree(repoDir, worktreePath, { branch = null, deleteBranch = false } = {}) {
  const r = spawnSync('git', ['worktree', 'remove', '--force', worktreePath], {
    cwd: repoDir,
    encoding: 'utf8'
  })
  if (deleteBranch && branch) {
    spawnSync('git', ['branch', '-D', branch], { cwd: repoDir, encoding: 'utf8' })
  }
  return { ok: r.status === 0, error: r.status === 0 ? null : (r.stderr || r.stdout || '').trim() }
}
