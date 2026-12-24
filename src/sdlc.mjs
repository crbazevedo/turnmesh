import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { diagnose } from './doctor.mjs'
import { checkReadme } from './readme-check.mjs'
import { renderBacklogMarkdown, validateRoadmap } from './roadmap.mjs'
import { findProgram, inspectProject } from './run.mjs'

function defaultEnv(extraPaths = []) {
  const localBin = join(homedir(), '.local', 'bin')
  const parts = [...extraPaths, localBin, process.env.PATH || ''].filter(Boolean)
  return { ...process.env, PATH: parts.join(':') }
}

/** First line of `--version`, or null when the program does not answer. */
function readVersion(path) {
  const res = spawnSync(path, ['--version'], { encoding: 'utf8', timeout: 5000 })
  return res.status === 0 ? (res.stdout || res.stderr || '').split(/\r?\n/)[0].trim() || null : null
}

/**
 * The diagnosis of this machine and of the current folder. Starts only git and gh.
 * `log` names an event log; by default events.jsonl in the folder, if there is one.
 */
export function runDoctor({ log = null, cwd = process.cwd(), self = 'turnmesh' } = {}) {
  return diagnose({
    find: findProgram,
    version: readVersion,
    read: (file) => {
      try { return readFileSync(resolve(cwd, file), 'utf8') } catch (err) {
        if (err.code === 'ENOENT') return null
        throw err
      }
    },
    exists: existsSync,
    project: inspectProject,
    nodeVersion: process.version,
    platform: process.platform,
    env: process.env,
    root: realpathSync(fileURLToPath(new URL('..', import.meta.url))),
    cwd,
    self
  }, { log })
}

/**
 * Evaluates standard SDLC release readiness for a local repository without
 * modifying state or pushing anything remotely.
 */
export function checkReleaseReadiness(repoDir, { extraPaths = [] } = {}) {
  const env = defaultEnv(extraPaths)
  const git = (args) => spawnSync('git', args, { cwd: repoDir, encoding: 'utf8', env, timeout: 5000 })

  const hasGit = existsSync(join(repoDir, '.git'))
  const branchRes = hasGit ? git(['rev-parse', '--abbrev-ref', 'HEAD']) : null
  const statusRes = hasGit ? git(['status', '--porcelain']) : null
  const remoteRes = hasGit ? git(['remote']) : null
  const branch = hasGit && branchRes?.status === 0 ? (branchRes.stdout || '').trim() : null
  const clean = hasGit && statusRes?.status === 0 && (statusRes.stdout || '').trim() === ''
  const remotes = hasGit && remoteRes?.status === 0 ? (remoteRes.stdout || '').trim().split(/\r?\n/).filter(Boolean) : []

  let version = null
  const pkgPath = join(repoDir, 'package.json')
  if (existsSync(pkgPath)) {
    try { version = JSON.parse(readFileSync(pkgPath, 'utf8')).version || null } catch { version = null }
  }

  const artifacts = {
    readme: existsSync(join(repoDir, 'README.md')),
    changelog: existsSync(join(repoDir, 'CHANGELOG.md')),
    docsIndex: existsSync(join(repoDir, 'docs', 'index.html')),
    gitignore: existsSync(join(repoDir, '.gitignore'))
  }

  const checks = [
    { id: 'git_repo', pass: hasGit },
    { id: 'clean_worktree', pass: clean },
    { id: 'version_declared', pass: Boolean(version) },
    { id: 'readme', pass: artifacts.readme },
    { id: 'readme_standard', pass: artifacts.readme ? checkReadme(readFileSync(join(repoDir, 'README.md'), 'utf8')).ok : false },
    { id: 'docs_index', pass: artifacts.docsIndex },
    { id: 'gitignore', pass: artifacts.gitignore }
  ]

  const roadmapPath = join(repoDir, 'roadmap.json')
  const backlogPath = join(repoDir, 'BACKLOG.md')
  const roadmap = { present: existsSync(roadmapPath), errors: [], drift: false }
  if (roadmap.present) {
    let doc = null
    let valid = false
    try {
      doc = JSON.parse(readFileSync(roadmapPath, 'utf8'))
      const v = validateRoadmap(doc)
      valid = v.ok
      roadmap.errors = v.errors
    } catch (err) {
      roadmap.errors = [`failed to parse roadmap.json: ${err.message}`]
    }
    checks.push({ id: 'roadmap_valid', pass: valid })
    let inSync = false
    if (valid && existsSync(backlogPath)) {
      const expected = renderBacklogMarkdown(doc)
      const actual = readFileSync(backlogPath, 'utf8')
      inSync = actual === expected
      roadmap.drift = !inSync
    } else {
      roadmap.drift = true
    }
    checks.push({ id: 'backlog_in_sync', pass: inSync })
  }

  return {
    repoDir,
    branch,
    version,
    clean,
    remotes,
    artifacts,
    roadmap,
    ok: checks.every((c) => c.pass),
    checks,
    publishBlocked: remotes.length === 0 ? 'no_remote_configured' : null
  }
}
